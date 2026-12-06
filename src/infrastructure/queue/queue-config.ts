import { ConfigError, readInteger } from "../persistence-config.js";
import type { RedisConfig } from "../connections/redis-config.js";

export interface QueueConfig {
    driver: "redis" | "memory";
    name: string;
    prefix: string;
    maxAttempts: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
    concurrency: number;
    lockDurationMs: number;
    enqueueTimeoutMs: number;
    maxPayloadBytes: number;
    shutdownTimeoutMs: number;
    failedRetentionSeconds: number;
    embeddedWorker: boolean;
}

const NAME_PATTERN = /^[a-z0-9-]{1,40}$/;
const PREFIX_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

function readDriver(env: NodeJS.ProcessEnv, redisConfig: RedisConfig): "redis" | "memory" {
    const raw = env.QUEUE_DRIVER;
    if (raw === undefined || raw === "") return redisConfig.enabled ? "redis" : "memory";
    if (raw !== "redis" && raw !== "memory") throw new ConfigError("QUEUE_DRIVER", "must be either redis or memory");
    if (raw === "redis" && !redisConfig.enabled) {
        throw new ConfigError("QUEUE_DRIVER", "is redis but REDIS_URL is not set");
    }
    return raw;
}

function readToken(env: NodeJS.ProcessEnv, name: string, fallback: string, pattern: RegExp, problem: string): string {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    if (!pattern.test(raw)) throw new ConfigError(name, problem);
    return raw;
}

function readFlag(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    if (raw === "1") return true;
    if (raw === "0") return false;
    throw new ConfigError(name, "must be either 1 or 0");
}

export function loadQueueConfig(env: NodeJS.ProcessEnv, redisConfig: RedisConfig): QueueConfig {
    const driver = readDriver(env, redisConfig);
    const backoffBaseMs = readInteger(env, "QUEUE_BACKOFF_BASE_MS", 1000, 10, 600_000);
    const backoffMaxMs = readInteger(env, "QUEUE_BACKOFF_MAX_MS", Math.max(60_000, backoffBaseMs), 10, 3_600_000);
    if (backoffMaxMs < backoffBaseMs) {
        throw new ConfigError("QUEUE_BACKOFF_MAX_MS", "must not be lower than QUEUE_BACKOFF_BASE_MS");
    }
    return {
        driver,
        name: readToken(env, "QUEUE_NAME", "jobs", NAME_PATTERN, "must use only [a-z0-9-], 1 to 40 characters"),
        prefix: readToken(
            env,
            "QUEUE_PREFIX",
            "sgfpc",
            PREFIX_PATTERN,
            "must use only [A-Za-z0-9_-], 1 to 40 characters",
        ),
        maxAttempts: readInteger(env, "QUEUE_MAX_ATTEMPTS", 5, 1, 20),
        backoffBaseMs,
        backoffMaxMs,
        concurrency: readInteger(env, "QUEUE_CONCURRENCY", 5, 1, 100),
        lockDurationMs: readInteger(env, "QUEUE_LOCK_DURATION_MS", 30_000, 5000, 600_000),
        enqueueTimeoutMs: readInteger(env, "QUEUE_ENQUEUE_TIMEOUT_MS", 500, 50, 5000),
        maxPayloadBytes: readInteger(env, "QUEUE_MAX_PAYLOAD_BYTES", 65_536, 1024, 1_048_576),
        shutdownTimeoutMs: readInteger(env, "QUEUE_SHUTDOWN_TIMEOUT_MS", 8000, 500, 60_000),
        failedRetentionSeconds: readInteger(env, "QUEUE_FAILED_RETENTION_SECONDS", 604_800, 60, 31_536_000),
        embeddedWorker: readFlag(env, "QUEUE_EMBEDDED_WORKER", true),
    };
}
