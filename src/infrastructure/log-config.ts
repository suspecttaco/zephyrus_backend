import type { LogThreshold } from "../application/logging/logger.js";
import { ConfigError } from "./persistence-config.js";

export interface LogConfig {
    level: LogThreshold;
}

const LEVELS: readonly LogThreshold[] = ["debug", "info", "warn", "error", "silent"];

export function loadLogConfig(env: NodeJS.ProcessEnv): LogConfig {
    const raw = env.LOG_LEVEL;
    if (raw === undefined || raw === "") return { level: "info" };
    const level = LEVELS.find((candidate) => candidate === raw);
    if (!level) throw new ConfigError("LOG_LEVEL", `must be one of ${LEVELS.join(", ")}`);
    return { level };
}
