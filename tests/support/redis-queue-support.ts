import { randomBytes } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { Queue } from "bullmq";
import { loadRedisConfig, type RedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { BullMqJobWorker, type BullMqWorkerDeps } from "../../src/infrastructure/queue/bullmq-job-worker.js";
import { deadLetterQueueName } from "../../src/infrastructure/queue/bullmq-dead-letters.js";
import { loadQueueConfig, type QueueConfig } from "../../src/infrastructure/queue/queue-config.js";
import { buildBullConnection, ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import type { JobQueueHarness } from "../contracts/job-queue-contract.js";
import { CONTRACT_POLICY } from "../contracts/job-queue-contract.js";

export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

export function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = connect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

export function randomPrefix(): string {
    return `itest-${randomBytes(4).toString("hex")}`;
}

export function enabledRedis(url = REDIS_URL): Extract<RedisConfig, { enabled: true }> {
    const config = loadRedisConfig({ REDIS_URL: url });
    if (!config.enabled) throw new Error("redis url must not be empty");
    return config;
}

export function testQueueConfig(prefix: string, overrides: Partial<QueueConfig> = {}): QueueConfig {
    const base = loadQueueConfig(
        {
            QUEUE_PREFIX: prefix,
            QUEUE_NAME: `q${randomBytes(3).toString("hex")}`,
            QUEUE_MAX_ATTEMPTS: String(CONTRACT_POLICY.maxAttempts),
            QUEUE_BACKOFF_BASE_MS: String(CONTRACT_POLICY.baseMs),
            QUEUE_BACKOFF_MAX_MS: String(CONTRACT_POLICY.maxMs),
            QUEUE_ENQUEUE_TIMEOUT_MS: "2000",
            QUEUE_SHUTDOWN_TIMEOUT_MS: "2000",
        },
        enabledRedis(),
    );
    return { ...base, ...overrides };
}

export async function obliterate(config: QueueConfig, redis = enabledRedis()): Promise<void> {
    for (const name of [config.name, deadLetterQueueName(config.name)]) {
        const queue = new Queue(name, { connection: buildBullConnection(redis, "producer"), prefix: config.prefix });
        queue.on("error", () => undefined);
        try {
            await queue.obliterate({ force: true });
        } finally {
            await queue.close();
        }
    }
}

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await condition())) {
        if (Date.now() > deadline) throw new Error("condition not reached in time");
        await sleep(20);
    }
}

export function createRedisHarness(prefix: string): () => Promise<JobQueueHarness> {
    return () => {
        const config = testQueueConfig(prefix);
        const redis = enabledRedis();
        const watcher = new ConnectionWatcher(() => undefined);
        const queue = new BullMqJobQueue(config, redis, watcher);
        const workers: BullMqJobWorker[] = [];
        return Promise.resolve({
            queue,
            policy: CONTRACT_POLICY,
            exactTiming: false,
            now: () => Date.now(),
            createWorker: (options = {}) => {
                const worker = new BullMqJobWorker(
                    {
                        ...config,
                        concurrency: options.concurrency ?? 5,
                        shutdownTimeoutMs: options.shutdownTimeoutMs ?? 2000,
                    },
                    redis,
                    watcher,
                    { log: () => undefined },
                );
                workers.push(worker);
                return worker;
            },
            step: () => sleep(20),
            dispose: async () => {
                await Promise.allSettled(workers.map((worker) => worker.stop()));
                await queue.close();
                await obliterate(config, redis);
            },
        });
    };
}

export function newWorker(
    config: QueueConfig,
    watcher: ConnectionWatcher,
    deps: BullMqWorkerDeps = {},
    redis = enabledRedis(),
): BullMqJobWorker {
    return new BullMqJobWorker(config, redis, watcher, { log: () => undefined, ...deps });
}

export interface TcpProxy {
    url: string;
    port: number;
    pause(): Promise<void>;
    resume(): Promise<void>;
    close(): Promise<void>;
}

export async function startProxy(target: string): Promise<TcpProxy> {
    const { hostname, port: targetPort } = new URL(target);
    const sockets = new Set<Socket>();
    const build = (): Server =>
        createServer((client) => {
            const upstream = connect({ host: hostname, port: Number(targetPort || 6379) });
            sockets.add(client);
            sockets.add(upstream);
            client.pipe(upstream);
            upstream.pipe(client);
            for (const socket of [client, upstream]) {
                socket.on("error", () => undefined);
                socket.on("close", () => {
                    sockets.delete(socket);
                    client.destroy();
                    upstream.destroy();
                });
            }
        });
    let server = build();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const stop = async (): Promise<void> => {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) =>
            server.close(() => {
                resolve();
            }),
        );
    };
    return {
        url: `redis://127.0.0.1:${String(port)}`,
        port,
        pause: stop,
        async resume() {
            server = build();
            await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
        },
        close: stop,
    };
}
