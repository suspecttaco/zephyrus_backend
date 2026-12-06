import type { JobQueue, JobWorker } from "../../application/job-queue.js";
import type { RedisConfig } from "../connections/redis-config.js";
import { BullMqJobQueue } from "./bullmq-job-queue.js";
import { BullMqJobWorker } from "./bullmq-job-worker.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "./memory-job-queue.js";
import type { QueueConfig } from "./queue-config.js";
import { ConnectionWatcher } from "./queue-connection.js";

export interface QueueRuntime {
    queue: JobQueue;
    createWorker(): JobWorker;
    close(): Promise<void>;
}

export interface QueueRuntimeInput {
    config: QueueConfig;
    redisConfig: RedisConfig;
    log?: (message: string) => void;
}

export function createQueueRuntime({ config, redisConfig, log }: QueueRuntimeInput): QueueRuntime {
    const policy = { maxAttempts: config.maxAttempts, baseMs: config.backoffBaseMs, maxMs: config.backoffMaxMs };

    if (config.driver === "memory") {
        const queue = new InMemoryJobQueue({ policy, maxPayloadBytes: config.maxPayloadBytes });
        return {
            queue,
            createWorker: () =>
                new InMemoryJobWorker(queue, {
                    concurrency: config.concurrency,
                    shutdownTimeoutMs: config.shutdownTimeoutMs,
                }),
            close: () => queue.close(),
        };
    }

    if (!redisConfig.enabled) throw new Error("the redis queue driver needs REDIS_URL");
    const watcher = new ConnectionWatcher(log);
    const queue = new BullMqJobQueue(config, redisConfig, watcher);
    return {
        queue,
        createWorker: () => new BullMqJobWorker(config, redisConfig, watcher, { log }),
        close: () => queue.close(),
    };
}
