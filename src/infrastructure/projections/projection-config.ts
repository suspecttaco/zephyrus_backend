import { readInteger } from "../persistence-config.js";

export interface ProjectionConfig {
    catchUpIntervalMs: number;
    batchSize: number;
}

export function loadProjectionConfig(env: NodeJS.ProcessEnv): ProjectionConfig {
    return {
        catchUpIntervalMs: readInteger(env, "PROJECTION_CATCHUP_INTERVAL_MS", 30_000, 1000, 3_600_000),
        batchSize: readInteger(env, "PROJECTION_BATCH_SIZE", 200, 1, 1000),
    };
}
