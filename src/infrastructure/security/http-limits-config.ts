import { readInteger } from "../persistence-config.js";

export const HTTP_BODY_LIMIT = { min: 1024, max: 10_485_760, default: 102_400 } as const;

export interface HttpLimitsConfig {
    bodyLimitBytes: number;
}

export function loadHttpLimits(env: NodeJS.ProcessEnv): HttpLimitsConfig {
    const { min, max, default: fallback } = HTTP_BODY_LIMIT;
    return { bodyLimitBytes: readInteger(env, "HTTP_BODY_LIMIT_BYTES", fallback, min, max) };
}
