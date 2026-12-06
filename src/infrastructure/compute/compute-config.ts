import type { ComputeDriver } from "../../application/compute-pool.js";
import { ConfigError, readInteger } from "../persistence-config.js";

export interface ComputeConfig {
    driver: ComputeDriver;
    minWorkers: number;
    maxWorkers: number;
    queueMax: number;
    taskTimeoutMs: number;
    shutdownTimeoutMs: number;
}

function readDriver(env: NodeJS.ProcessEnv): ComputeDriver {
    const raw = env.COMPUTE_DRIVER;
    if (raw === undefined || raw === "") return "workerpool";
    if (raw !== "workerpool" && raw !== "inline") {
        throw new ConfigError("COMPUTE_DRIVER", "must be either workerpool or inline");
    }
    return raw;
}

export function loadComputeConfig(env: NodeJS.ProcessEnv): ComputeConfig {
    const driver = readDriver(env);
    const minWorkers = readInteger(env, "COMPUTE_MIN_WORKERS", 0, 0, 16);
    const maxWorkers = readInteger(env, "COMPUTE_MAX_WORKERS", 2, 1, 32);
    if (minWorkers > maxWorkers) {
        throw new ConfigError("COMPUTE_MIN_WORKERS", "must not be higher than COMPUTE_MAX_WORKERS");
    }
    return {
        driver,
        minWorkers,
        maxWorkers,
        queueMax: readInteger(env, "COMPUTE_QUEUE_MAX", 100, 0, 1000),
        taskTimeoutMs: readInteger(env, "COMPUTE_TASK_TIMEOUT_MS", 30_000, 100, 600_000),
        shutdownTimeoutMs: readInteger(env, "COMPUTE_SHUTDOWN_TIMEOUT_MS", 5000, 500, 60_000),
    };
}
