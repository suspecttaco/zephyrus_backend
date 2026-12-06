import { Queue, type Job } from "bullmq";
import { pageBounds, sanitizeReason, type DeadLetter, type JobData, type Page } from "../../application/job-queue.js";
import {
    buildBullConnection,
    type ConnectionWatcher,
    type EnabledRedisConfig,
    watchConnection,
} from "./queue-connection.js";
import type { QueueConfig } from "./queue-config.js";

export interface DeadLetterRecord {
    id: string;
    name: string;
    data: JobData;
    reason: string;
    attempts: number;
    enqueuedAt: Date;
    failedAt: Date;
}

export interface DeadLetterStore {
    add(record: DeadLetterRecord): Promise<void>;
    has(id: string): Promise<boolean>;
    get(id: string): Promise<DeadLetter | undefined>;
    list(page?: Page): Promise<DeadLetter[]>;
    remove(id: string): Promise<boolean>;
    count(): Promise<number>;
    close(): Promise<void>;
}

interface StoredLetter {
    id: string;
    name: string;
    data: JobData;
    reason: string;
    attempts: number;
    enqueuedAt: number;
    failedAt: number;
}

export function deadLetterQueueName(queueName: string): string {
    return `${queueName}-dlq`;
}

// BullMQ rechaza ids enteros: los ids autogenerados de la cola principal lo son, asi que la
// copia en la DLQ usa una clave con prefijo y guarda el id original en los datos.
const KEY_PREFIX = "dlq-";

const keyOf = (id: string): string => `${KEY_PREFIX}${id}`;

function toLetter(job: Job): DeadLetter {
    const stored = job.data as StoredLetter;
    return {
        id: stored.id,
        name: stored.name,
        data: stored.data,
        reason: sanitizeReason(stored.reason),
        attempts: stored.attempts,
        enqueuedAt: new Date(stored.enqueuedAt),
        failedAt: new Date(stored.failedAt),
    };
}

export class BullMqDeadLetters implements DeadLetterStore {
    private readonly queue: Queue;
    private readonly mute: () => void;
    private closing: Promise<void> | undefined;

    constructor(config: QueueConfig, redis: EnabledRedisConfig, watcher: ConnectionWatcher) {
        this.queue = new Queue(deadLetterQueueName(config.name), {
            connection: buildBullConnection(redis, "producer"),
            prefix: config.prefix,
        });
        this.mute = watchConnection(this.queue, watcher);
    }

    async add(record: DeadLetterRecord): Promise<void> {
        const stored: StoredLetter = {
            id: record.id,
            name: record.name,
            data: record.data,
            reason: sanitizeReason(record.reason),
            attempts: record.attempts,
            enqueuedAt: record.enqueuedAt.getTime(),
            failedAt: record.failedAt.getTime(),
        };
        // Un jobId repetido lo ignora BullMQ: el volcado es idempotente.
        await this.queue.add("dead", stored, { jobId: keyOf(record.id), removeOnComplete: true });
    }

    async has(id: string): Promise<boolean> {
        return (await this.queue.getJob(keyOf(id))) !== undefined;
    }

    async get(id: string): Promise<DeadLetter | undefined> {
        const job = await this.queue.getJob(keyOf(id));
        return job === undefined ? undefined : toLetter(job);
    }

    async list(page?: Page): Promise<DeadLetter[]> {
        const { limit, offset } = pageBounds(page);
        const jobs = await this.queue.getJobs(["waiting"], offset, offset + limit - 1, true);
        return jobs.map((job) => toLetter(job as Job));
    }

    async remove(id: string): Promise<boolean> {
        const job = await this.queue.getJob(keyOf(id));
        if (job === undefined) return false;
        await job.remove();
        return true;
    }

    count(): Promise<number> {
        return this.queue.getJobCountByTypes("waiting");
    }

    close(): Promise<void> {
        this.mute();
        this.closing ??= this.queue.close();
        return this.closing;
    }
}
