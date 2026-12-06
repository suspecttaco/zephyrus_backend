import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import {
    sanitizeReason,
    type JobData,
    type JobHandler,
    type JobResult,
    type JobWorker,
} from "../../application/job-queue.js";
import { retryDelayMs } from "../../application/retry-policy.js";
import { BullMqDeadLetters, type DeadLetterStore } from "./bullmq-dead-letters.js";
import { buildJobContext, noHandlerReason } from "./job-context.js";
import type { QueueConfig } from "./queue-config.js";
import { lineLogger } from "../../application/logging/logger.js";
import type { Logger } from "../../application/logging/logger.js";
import {
    buildBullConnection,
    watchConnection,
    type ConnectionWatcher,
    type EnabledRedisConfig,
} from "./queue-connection.js";
import { reconnectDelay } from "../connections/redis-connection.js";

export class JobNackError extends Error {
    constructor(reason: string) {
        super(reason);
        this.name = "JobNackError";
    }
}

export interface BullMqWorkerDeps {
    log?: (message: string) => void;
    deadLetters?: DeadLetterStore;
    stalledIntervalMs?: number;
}

const SWEEP_PAGE = 100;

export function isDefinitiveFailure(error: Error, attemptsMade: number, maxAttempts: number): boolean {
    return error instanceof UnrecoverableError || attemptsMade >= maxAttempts;
}

export function settleResult(result: JobResult): void {
    if (result.outcome === "ack") return;
    const reason = sanitizeReason(result.reason);
    if (result.retry) throw new JobNackError(reason);
    throw new UnrecoverableError(reason);
}

export type JobLike = Pick<Job, "id" | "name" | "data" | "attemptsStarted" | "opts" | "timestamp">;

export async function runHandler(
    handlers: ReadonlyMap<string, JobHandler>,
    job: JobLike,
    fallbackMaxAttempts: number,
): Promise<void> {
    const handler = handlers.get(job.name);
    if (handler === undefined) throw new UnrecoverableError(noHandlerReason(job.name));
    const context = buildJobContext({
        id: job.id ?? "",
        name: job.name,
        data: job.data as JobData,
        attempt: job.attemptsStarted,
        maxAttempts: job.opts.attempts ?? fallbackMaxAttempts,
        enqueuedAt: new Date(job.timestamp),
    });
    let result: JobResult;
    try {
        result = await handler(context);
    } catch (error) {
        throw new JobNackError(sanitizeReason(error));
    }
    settleResult(result);
}

export class BullMqJobWorker implements JobWorker {
    private readonly handlers = new Map<string, JobHandler>();
    private readonly deadLetters: DeadLetterStore;
    private readonly logger: Logger;
    private worker: Worker | undefined;
    private mute: () => void = () => undefined;
    private stopping: Promise<void> | undefined;
    private stopped = false;
    private sweepTimer: NodeJS.Timeout | undefined;

    constructor(
        private readonly config: QueueConfig,
        private readonly redis: EnabledRedisConfig,
        private readonly watcher: ConnectionWatcher,
        private readonly deps: BullMqWorkerDeps = {},
    ) {
        this.logger = lineLogger(deps.log);
        this.deadLetters = deps.deadLetters ?? new BullMqDeadLetters(config, redis, watcher);
    }

    register(name: string, handler: JobHandler): void {
        if (this.worker !== undefined) throw new Error("handlers must be registered before the worker starts");
        this.handlers.set(name, handler);
    }

    start(): Promise<void> {
        if (this.worker !== undefined) return Promise.resolve();
        const worker = new Worker(this.config.name, (job) => this.process(job), {
            connection: buildBullConnection(this.redis, "worker"),
            prefix: this.config.prefix,
            concurrency: this.config.concurrency,
            lockDuration: this.config.lockDurationMs,
            ...(this.deps.stalledIntervalMs === undefined ? {} : { stalledInterval: this.deps.stalledIntervalMs }),
            settings: {
                backoffStrategy: (attemptsMade: number) =>
                    retryDelayMs(attemptsMade, {
                        baseMs: this.config.backoffBaseMs,
                        maxMs: this.config.backoffMaxMs,
                    }),
            },
        });
        this.worker = worker;
        this.mute = watchConnection(worker, this.watcher);
        worker.on("failed", (job, error) => {
            if (job !== undefined) void this.onFailed(job, error);
        });
        this.scheduleSweep(0);
        return Promise.resolve();
    }

    private process(job: Job): Promise<void> {
        return runHandler(this.handlers, job, this.config.maxAttempts);
    }

    private async onFailed(job: Job, error: Error): Promise<void> {
        this.logger.warn("queue_worker_warning", {
            what: "job_failed",
            jobId: job.id ?? "?",
            name: job.name,
            attempt: job.attemptsMade,
        });
        const maxAttempts = job.opts.attempts ?? this.config.maxAttempts;
        try {
            // Los estancados agotan el limite sin pasar por el procesador: el estado "failed" es la fuente de verdad.
            const definitive =
                isDefinitiveFailure(error, job.attemptsMade, maxAttempts) || (await job.getState()) === "failed";
            if (definitive) await this.dump(job, error);
        } catch {
            this.logger.warn("queue_worker_warning", { what: "dead_letter_write_failed", jobId: job.id ?? "?" });
        }
    }

    private async dump(job: Job, error: Error): Promise<void> {
        if (job.id === undefined) return;
        await this.deadLetters.add({
            id: job.id,
            name: job.name,
            data: job.data as JobData,
            reason: error.message,
            attempts: job.attemptsMade,
            enqueuedAt: new Date(job.timestamp),
            failedAt: new Date(job.finishedOn ?? Date.now()),
        });
    }

    // Completa los volcados que fallaron antes (Redis caido, proceso muerto): idempotente por jobId.
    private scheduleSweep(attempt: number): void {
        if (this.stopped) return;
        const run = (): void => {
            this.sweepTimer = undefined;
            this.sweepFailed().catch(() => {
                this.scheduleSweep(attempt + 1);
            });
        };
        if (attempt === 0) run();
        else this.sweepTimer = setTimeout(run, reconnectDelay(attempt)).unref();
    }

    async sweepFailed(): Promise<void> {
        const worker = this.worker;
        if (worker === undefined) return;
        const queue = await worker.waitUntilReady().then(() => this.failedReader());
        try {
            for (let start = 0; ; start += SWEEP_PAGE) {
                const jobs = await queue.getJobs(["failed"], start, start + SWEEP_PAGE - 1, true);
                for (const job of jobs) {
                    if (job.id === undefined || (await this.deadLetters.has(job.id))) continue;
                    await this.dump(job as Job, new Error(job.failedReason));
                }
                if (jobs.length < SWEEP_PAGE) return;
            }
        } finally {
            await queue.close();
        }
    }

    private failedReader(): Queue {
        return new Queue(this.config.name, {
            connection: buildBullConnection(this.redis, "producer"),
            prefix: this.config.prefix,
        });
    }

    stop(): Promise<void> {
        this.stopping ??= this.shutdown();
        return this.stopping;
    }

    private async shutdown(): Promise<void> {
        this.stopped = true;
        this.mute();
        clearTimeout(this.sweepTimer);
        const worker = this.worker;
        if (worker !== undefined) {
            let timer: NodeJS.Timeout | undefined;
            // Sin Redis no hay trabajos activos que esperar: se fuerza el cierre sin agotar el plazo.
            const offline = this.watcher.state === "down";
            const expired = new Promise<"expired">((resolve) => {
                timer = setTimeout(
                    () => {
                        resolve("expired");
                    },
                    offline ? 0 : this.config.shutdownTimeoutMs,
                );
            });
            // pause() deja de tomar trabajos y espera a los activos. No se usa close() para esperar: una vez
            // iniciado, un segundo close(true) devuelve la misma promesa y no puede forzar el cierre.
            const drained = worker.pause().then(() => "drained" as const);
            const outcome = await Promise.race([drained, expired]).finally(() => {
                clearTimeout(timer);
            });
            // Forzado: el bloqueo expira y el trabajo se reasigna por estancamiento sin perderse.
            await worker.close(outcome === "expired").catch(() => undefined);
        }
        await this.deadLetters.close().catch(() => undefined);
    }
}
