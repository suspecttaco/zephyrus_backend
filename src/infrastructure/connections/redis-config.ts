import { ConfigError, readInteger } from "../persistence-config.js";

export type RedisConfig =
    { enabled: false } | { enabled: true; url: string; connectTimeoutMs: number; commandTimeoutMs: number };

const MAX_DATABASE_INDEX = 15;

function validateUrl(raw: string): void {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new ConfigError("REDIS_URL", "is not a valid URL");
    }
    if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
        throw new ConfigError("REDIS_URL", "must use the redis:// or rediss:// scheme");
    }
    if (url.hostname === "") throw new ConfigError("REDIS_URL", "must include a host");
    const index = /^\/(\d{1,2})$/.exec(url.pathname);
    const validPath = url.pathname === "" || url.pathname === "/" || (index && Number(index[1]) <= MAX_DATABASE_INDEX);
    if (!validPath) {
        throw new ConfigError("REDIS_URL", "database index must be an integer between 0 and 15");
    }
}

export function loadRedisConfig(env: NodeJS.ProcessEnv): RedisConfig {
    const url = env.REDIS_URL?.trim();
    if (url === undefined || url === "") return { enabled: false };
    validateUrl(url);
    return {
        enabled: true,
        url,
        connectTimeoutMs: readInteger(env, "REDIS_CONNECT_TIMEOUT_MS", 1000, 100, 10_000),
        commandTimeoutMs: readInteger(env, "REDIS_COMMAND_TIMEOUT_MS", 300, 50, 5000),
    };
}
