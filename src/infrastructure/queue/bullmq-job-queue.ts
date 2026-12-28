import { Queue, type JobsOptions } from "bullmq";
import {
    InvalidJobError,
    QueueUnavailableError,
    type DeadLetter,
    type EnqueueOptions,
    type EnqueueReceipt,
    type JobData,
    type JobQueue,
    type Page,
    type QueueStats,
} from "../../application/job-queue.js";
import { purgeOldDeadLetters } from "../../application/dead-letter-purge.js";
import { assertEnqueueable } from "../../application/job-validation.js";
import { BullMqDeadLetters, type DeadLetterStore } from "./bullmq-dead-letters.js";
import type { QueueConfig } from "./queue-config.js";
import {
    buildBullConnection,
    watchConnection,
    type ConnectionWatcher,
    type EnabledRedisConfig,
} from "./queue-connection.js";

const COMPLETED_MAX_AGE_SECONDS = 3600;
const COMPLETED_MAX_COUNT = 1000;

export function jobOptions(config: QueueConfig, options: EnqueueOptions = {}): JobsOptions {
    return {
        jobId: options.jobId,
        delay: options.delayMs,
        attempts: config.maxAttempts,
        backoff: { type: "custom" },
        removeOnComplete: options.releaseOnComplete === true || {
            age: COMPLETED_MAX_AGE_SECONDS,
            count: COMPLETED_MAX_COUNT,
        },
        removeOnFail: { age: config.failedRetentionSeconds },
        // Sin pila en Redis: el motivo del fallo ya viaja saneado en failedReason.
        stackTraceLimit: 0,
    };
}

export class BullMqJobQueue implements JobQueue {
    readonly driver = "redis" as const;
    private readonly queue: Queue;
    private readonly deadLetterStore: DeadLetterStore;
    private readonly mute: () => void;
    private closing: Promise<void> | undefined;

    constructor(
        private readonly config: QueueConfig,
        redis: EnabledRedisConfig,
        private readonly watcher: ConnectionWatcher,
        deadLetters?: DeadLetterStore,
    ) {
        this.queue = new Queue(config.name, {
            connection: buildBullConnection(redis, "producer"),
            prefix: config.prefix,
        });
        this.mute = watchConnection(this.queue, watcher);
        this.deadLetterStore = deadLetters ?? new BullMqDeadLetters(config, redis, watcher);
    }

    private guarded<T>(operation: () => Promise<T>): Promise<T> {
        if (this.closing !== undefined) return Promise.reject(new QueueUnavailableError("job queue is closed"));
        if (this.watcher.state === "down") return Promise.reject(new QueueUnavailableError());
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new QueueUnavailableError("job queue did not answer in time"));
            }, this.config.enqueueTimeoutMs);
        });
        const attempt = operation().catch((error: unknown) => {
            throw error instanceof InvalidJobError || error instanceof QueueUnavailableError
                ? error
                : new QueueUnavailableError();
        });
        // Si gana el plazo, el rechazo tardio de la operacion se absorbe.
        attempt.catch(() => undefined);
        return Promise.race([attempt, deadline]).finally(() => {
            clearTimeout(timer);
        });
    }

    enqueue(name: string, data: JobData, options: EnqueueOptions = {}): Promise<EnqueueReceipt> {
        try {
            assertEnqueueable(name, data, options, this.config.maxPayloadBytes);
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new InvalidJobError("invalid job"));
        }
        return this.guarded(async () => {
            const { jobId } = options;
            if (jobId !== undefined) {
                const [existing, dead] = await Promise.all([this.queue.getJob(jobId), this.deadLetterStore.has(jobId)]);
                if (existing !== undefined || dead) return { id: jobId, duplicate: true };
            }
            const job = await this.queue.add(name, data, jobOptions(this.config, options));
            const id = job.id;
            if (id === undefined) throw new QueueUnavailableError("job queue returned no job id");
            return { id, duplicate: false };
        });
    }

    stats(): Promise<QueueStats> {
        return this.guarded(async () => {
            const [counts, deadLettered, workers] = await Promise.all([
                this.queue.getJobCounts("waiting", "active", "delayed", "failed"),
                this.deadLetterStore.count(),
                this.queue.getWorkersCount(),
            ]);
            return {
                waiting: counts.waiting,
                active: counts.active,
                delayed: counts.delayed,
                failed: counts.failed,
                deadLettered,
                workers,
            };
        });
    }

    deadLetters(page?: Page): Promise<DeadLetter[]> {
        return this.guarded(() => this.deadLetterStore.list(page));
    }

    retryDeadLetter(id: string): Promise<boolean> {
        return this.guarded(async () => {
            const letter = await this.deadLetterStore.get(id);
            if (letter === undefined) return false;
            // El original fallido conserva el jobId: hay que retirarlo antes de reencolar con intentos nuevos.
            const releaseOnComplete = await this.removeFailedOriginal(id);
            await this.queue.add(letter.name, letter.data, jobOptions(this.config, { jobId: id, releaseOnComplete }));
            await this.deadLetterStore.remove(id);
            return true;
        });
    }

    discardDeadLetter(id: string): Promise<boolean> {
        return this.guarded(async () => {
            if (!(await this.deadLetterStore.has(id))) return false;
            await this.removeFailedOriginal(id);
            await this.deadLetterStore.remove(id);
            return true;
        });
    }

    purgeDeadLetters(before: Date, limit: number): Promise<number> {
        return purgeOldDeadLetters(this, before, limit);
    }

    private async removeFailedOriginal(id: string): Promise<boolean> {
        const original = await this.queue.getJob(id);
        if (original === undefined || !(await original.isFailed())) return false;
        const releaseOnComplete = original.opts.removeOnComplete === true;
        await original.remove();
        return releaseOnComplete;
    }

    close(): Promise<void> {
        this.mute();
        this.closing ??= Promise.allSettled([this.queue.close(), this.deadLetterStore.close()]).then(() => undefined);
        return this.closing;
    }
}
