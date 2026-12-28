import { randomUUID } from "node:crypto";
import {
    pageBounds,
    sanitizeReason,
    type DeadLetter,
    type EnqueueOptions,
    type EnqueueReceipt,
    type JobData,
    type JobHandler,
    type JobQueue,
    type JobResult,
    type JobWorker,
    type Page,
    type QueueStats,
} from "../../application/job-queue.js";
import { purgeOldDeadLetters } from "../../application/dead-letter-purge.js";
import { assertEnqueueable } from "../../application/job-validation.js";
import { retryDelayMs, type RetryPolicy } from "../../application/retry-policy.js";
import { buildJobContext, noHandlerReason } from "./job-context.js";

export interface MemoryQueueDeps {
    policy: RetryPolicy;
    maxPayloadBytes: number;
    now?: () => Date;
    setTimer?: (callback: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

interface MemoryJob {
    id: string;
    name: string;
    data: JobData;
    enqueuedAt: Date;
    attemptsMade: number;
    releaseOnComplete: boolean;
    timer?: unknown;
}

interface FailedJob {
    job: MemoryJob;
    failedAt: Date;
}

const COMPLETED_RETENTION_MS = 3_600_000;
const COMPLETED_RETENTION_COUNT = 1000;

export class MemoryQueueState {
    readonly waiting: MemoryJob[] = [];
    readonly active = new Map<string, MemoryJob>();
    readonly delayed = new Map<string, MemoryJob>();
    readonly failed = new Map<string, FailedJob>();
    readonly deadLetters = new Map<string, DeadLetter>();
    readonly completed = new Map<string, number>();
    readonly wakeups = new Set<() => void>();
    workers = 0;
    closed = false;
    readonly now: () => Date;
    readonly setTimer: (callback: () => void, ms: number) => unknown;
    readonly clearTimer: (handle: unknown) => void;

    constructor(readonly deps: MemoryQueueDeps) {
        this.now = deps.now ?? (() => new Date());
        this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
        this.clearTimer =
            deps.clearTimer ??
            ((handle) => {
                clearTimeout(handle as NodeJS.Timeout);
            });
    }

    has(id: string): boolean {
        this.pruneCompleted();
        return (
            this.active.has(id) ||
            this.delayed.has(id) ||
            this.deadLetters.has(id) ||
            this.failed.has(id) ||
            this.completed.has(id) ||
            this.waiting.some((job) => job.id === id)
        );
    }

    markCompleted(id: string): void {
        this.completed.set(id, this.now().getTime());
        this.pruneCompleted();
    }

    private pruneCompleted(): void {
        const cutoff = this.now().getTime() - COMPLETED_RETENTION_MS;
        for (const [id, at] of this.completed) {
            if (at < cutoff || this.completed.size > COMPLETED_RETENTION_COUNT) this.completed.delete(id);
        }
    }

    wake(): void {
        for (const wakeup of [...this.wakeups]) wakeup();
    }
}

export class InMemoryJobQueue implements JobQueue {
    readonly driver = "memory" as const;
    readonly state: MemoryQueueState;

    constructor(deps: MemoryQueueDeps) {
        this.state = new MemoryQueueState(deps);
    }

    enqueue(name: string, data: JobData, options: EnqueueOptions = {}): Promise<EnqueueReceipt> {
        try {
            assertEnqueueable(name, data, options, this.state.deps.maxPayloadBytes);
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error("invalid job"));
        }
        const id = options.jobId ?? randomUUID();
        if (options.jobId !== undefined && this.state.has(id)) return Promise.resolve({ id, duplicate: true });
        const job: MemoryJob = {
            id,
            name,
            data: structuredClone(data),
            enqueuedAt: this.state.now(),
            attemptsMade: 0,
            releaseOnComplete: options.releaseOnComplete === true,
        };
        if (options.delayMs !== undefined && options.delayMs > 0) {
            this.delay(job, options.delayMs);
        } else {
            this.state.waiting.push(job);
        }
        this.state.wake();
        return Promise.resolve({ id, duplicate: false });
    }

    private delay(job: MemoryJob, ms: number): void {
        this.state.delayed.set(job.id, job);
        job.timer = this.state.setTimer(() => {
            if (this.state.delayed.delete(job.id)) {
                this.state.waiting.push(job);
                this.state.wake();
            }
        }, ms);
    }

    stats(): Promise<QueueStats> {
        const { state } = this;
        return Promise.resolve({
            waiting: state.waiting.length,
            active: state.active.size,
            delayed: state.delayed.size,
            failed: state.failed.size,
            deadLettered: state.deadLetters.size,
            workers: state.workers,
        });
    }

    deadLetters(page?: Page): Promise<DeadLetter[]> {
        const { limit, offset } = pageBounds(page);
        return Promise.resolve([...this.state.deadLetters.values()].slice(offset, offset + limit).map(cloneLetter));
    }

    retryDeadLetter(id: string): Promise<boolean> {
        const letter = this.state.deadLetters.get(id);
        if (letter === undefined) return Promise.resolve(false);
        const releaseOnComplete = this.state.failed.get(id)?.job.releaseOnComplete === true;
        this.state.deadLetters.delete(id);
        this.state.failed.delete(id);
        this.state.waiting.push({
            id,
            name: letter.name,
            data: structuredClone(letter.data),
            enqueuedAt: this.state.now(),
            attemptsMade: 0,
            releaseOnComplete,
        });
        this.state.wake();
        return Promise.resolve(true);
    }

    discardDeadLetter(id: string): Promise<boolean> {
        this.state.failed.delete(id);
        return Promise.resolve(this.state.deadLetters.delete(id));
    }

    purgeDeadLetters(before: Date, limit: number): Promise<number> {
        return purgeOldDeadLetters(this, before, limit);
    }

    close(): Promise<void> {
        this.state.closed = true;
        for (const job of this.state.delayed.values()) this.state.clearTimer(job.timer);
        this.state.delayed.clear();
        return Promise.resolve();
    }
}

function cloneLetter(letter: DeadLetter): DeadLetter {
    return {
        ...letter,
        data: structuredClone(letter.data),
        enqueuedAt: new Date(letter.enqueuedAt),
        failedAt: new Date(letter.failedAt),
    };
}

export interface MemoryWorkerOptions {
    concurrency: number;
    shutdownTimeoutMs: number;
}

export class InMemoryJobWorker implements JobWorker {
    private readonly handlers = new Map<string, JobHandler>();
    private started = false;
    private stopped = false;
    private running = 0;
    private readonly inFlight = new Map<string, { job: MemoryJob; abandoned: boolean }>();
    private readonly wakeup = (): void => {
        this.pump();
    };
    private stopping: Promise<void> | undefined;

    constructor(
        private readonly queue: InMemoryJobQueue,
        private readonly options: MemoryWorkerOptions,
    ) {}

    private get state(): MemoryQueueState {
        return this.queue.state;
    }

    register(name: string, handler: JobHandler): void {
        if (this.started) throw new Error("handlers must be registered before the worker starts");
        this.handlers.set(name, handler);
    }

    start(): Promise<void> {
        if (this.started) return Promise.resolve();
        this.started = true;
        this.state.workers += 1;
        this.state.wakeups.add(this.wakeup);
        this.pump();
        return Promise.resolve();
    }

    stop(): Promise<void> {
        this.stopping ??= this.shutdown();
        return this.stopping;
    }

    private async shutdown(): Promise<void> {
        if (!this.started) return;
        this.stopped = true;
        this.state.wakeups.delete(this.wakeup);
        const finished = await this.waitForActive();
        if (!finished) this.abandonActive();
        this.state.workers -= 1;
        this.state.wake();
    }

    private waitForActive(): Promise<boolean> {
        if (this.running === 0) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
            const timer = this.state.setTimer(() => {
                this.idleListeners.delete(listener);
                resolve(false);
            }, this.options.shutdownTimeoutMs);
            const listener = (): void => {
                if (this.running > 0) return;
                this.state.clearTimer(timer);
                this.idleListeners.delete(listener);
                resolve(true);
            };
            this.idleListeners.add(listener);
        });
    }

    private readonly idleListeners = new Set<() => void>();

    // Equivale al bloqueo vencido de BullMQ: el trabajo vuelve a la cola y el intento cuenta como fallido.
    private abandonActive(): void {
        for (const entry of this.inFlight.values()) {
            entry.abandoned = true;
            this.state.active.delete(entry.job.id);
            this.fail(entry.job, "job stalled: worker stopped before confirming", true);
        }
        this.inFlight.clear();
        this.running = 0;
    }

    private pump(): void {
        while (!this.stopped && this.running < this.options.concurrency) {
            const job = this.state.waiting.shift();
            if (job === undefined) break;
            this.running += 1;
            this.state.active.set(job.id, job);
            const entry = { job, abandoned: false };
            this.inFlight.set(job.id, entry);
            void this.execute(entry).finally(() => {
                if (!entry.abandoned) {
                    this.running -= 1;
                    this.inFlight.delete(job.id);
                }
                for (const listener of [...this.idleListeners]) listener();
                this.pump();
                this.state.wake();
            });
        }
    }

    private async execute(entry: { job: MemoryJob; abandoned: boolean }): Promise<void> {
        const { job } = entry;
        const handler = this.handlers.get(job.name);
        let result: JobResult;
        if (handler === undefined) {
            result = { outcome: "nack", reason: noHandlerReason(job.name), retry: false };
        } else {
            const context = buildJobContext({
                ...job,
                attempt: job.attemptsMade + 1,
                maxAttempts: this.state.deps.policy.maxAttempts,
            });
            try {
                result = await handler(context);
            } catch (error) {
                result = { outcome: "nack", reason: sanitizeReason(error), retry: true };
            }
        }
        if (entry.abandoned) return;
        this.state.active.delete(job.id);
        if (result.outcome === "ack") {
            if (!job.releaseOnComplete) this.state.markCompleted(job.id);
            return;
        }
        this.fail(job, result.reason, result.retry);
    }

    private fail(job: MemoryJob, reason: string, retry: boolean): void {
        job.attemptsMade += 1;
        if (retry && job.attemptsMade < this.state.deps.policy.maxAttempts) {
            const ms = retryDelayMs(job.attemptsMade, this.state.deps.policy);
            this.state.delayed.set(job.id, job);
            job.timer = this.state.setTimer(() => {
                if (this.state.delayed.delete(job.id)) {
                    this.state.waiting.push(job);
                    this.state.wake();
                }
            }, ms);
            return;
        }
        const failedAt = this.state.now();
        this.state.failed.set(job.id, { job, failedAt });
        if (!this.state.deadLetters.has(job.id)) {
            this.state.deadLetters.set(job.id, {
                id: job.id,
                name: job.name,
                data: structuredClone(job.data),
                reason: sanitizeReason(reason),
                attempts: job.attemptsMade,
                enqueuedAt: job.enqueuedAt,
                failedAt,
            });
        }
    }

    drain(): Promise<void> {
        const idle = (): boolean => this.running === 0 && this.state.waiting.length === 0;
        if (idle()) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const check = (): void => {
                if (!idle()) return;
                this.state.wakeups.delete(check);
                resolve();
            };
            this.state.wakeups.add(check);
        });
    }
}
