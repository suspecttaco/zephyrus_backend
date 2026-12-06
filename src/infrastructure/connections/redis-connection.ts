import { Redis, type RedisOptions } from "ioredis";
import { lineLogger } from "../../application/logging/logger.js";
import type { RedisConfig } from "./redis-config.js";
import { createSingleton, type Singleton } from "./singleton.js";

export interface RedisConnection {
    state(): "up" | "down";
    ping(): Promise<void>;
    eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    close(): Promise<void>;
}

export interface RedisClientLike {
    readonly status: string;
    connect(): Promise<void>;
    ping(): Promise<string>;
    eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    quit(): Promise<unknown>;
    disconnect(): void;
    on(event: "ready" | "error" | "close" | "end", listener: (...args: unknown[]) => void): unknown;
}

export interface RedisConnectionDeps {
    createClient?: (url: string, options: RedisOptions) => RedisClientLike;
    warn?: (message: string) => void;
}

const QUIT_TIMEOUT_MS = 1000;
const BACKOFF_BASE_MS = 200;
const BACKOFF_MAX_MS = 5000;

export function reconnectDelay(attempt: number): number {
    return Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_MAX_MS);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(message));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        clearTimeout(timer);
    });
}

function errorCode(error: unknown): string | undefined {
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    return typeof code === "string" ? code : undefined;
}

function defaultCreateClient(url: string, options: RedisOptions): RedisClientLike {
    return new Redis(url, options);
}

function buildConnection(config: Extract<RedisConfig, { enabled: true }>, deps: RedisConnectionDeps): RedisConnection {
    const createClient = deps.createClient ?? defaultCreateClient;
    const logger = lineLogger(deps.warn);

    const client = createClient(config.url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: config.connectTimeoutMs,
        commandTimeout: config.commandTimeoutMs,
        retryStrategy: reconnectDelay,
        reconnectOnError: () => false,
    });

    let reported: "up" | "down" | undefined;
    let closing = false;

    const markDown = (error?: unknown): void => {
        if (closing || reported === "down") return;
        reported = "down";
        logger.warn("redis_unavailable", { code: errorCode(error) });
    };

    client.on("ready", () => {
        if (closing) return;
        if (reported === "down") logger.info("redis_recovered");
        reported = "up";
    });
    client.on("error", markDown);
    client.on("close", () => {
        markDown();
    });
    client.on("end", () => {
        markDown();
    });

    client.connect().catch(() => undefined);

    let closed: Promise<void> | undefined;

    return {
        state: () => (!closing && client.status === "ready" ? "up" : "down"),
        async ping() {
            if (client.status !== "ready") throw new Error("redis not ready");
            const reply = await withTimeout(client.ping(), config.commandTimeoutMs, "redis ping timed out");
            if (reply !== "PONG") throw new Error("unexpected redis reply");
        },
        async eval(script, numKeys, ...args) {
            if (client.status !== "ready") throw new Error("redis not ready");
            return withTimeout(client.eval(script, numKeys, ...args), config.commandTimeoutMs, "redis eval timed out");
        },
        close() {
            closed ??= (async () => {
                closing = true;
                if (client.status === "ready") {
                    try {
                        await withTimeout(client.quit(), QUIT_TIMEOUT_MS, "redis quit timed out");
                    } catch {
                        client.disconnect();
                    }
                } else {
                    client.disconnect();
                }
            })();
            return closed;
        },
    };
}

export function createRedisConnection(
    config: Extract<RedisConfig, { enabled: true }>,
    deps: RedisConnectionDeps = {},
): Singleton<RedisConnection> {
    return createSingleton({
        name: "redis",
        create: () => buildConnection(config, deps),
        dispose: (connection) => connection.close(),
    });
}
