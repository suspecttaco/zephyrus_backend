import {
    DEFAULT_REFRESH_RATE_LIMIT_CONFIG,
    DEFAULT_SESSION_CONFIG,
    type RefreshRateLimitConfig,
    type SessionConfig,
} from "../../application/session-config.js";
import { ConfigError, readBoolean, readInteger } from "../persistence-config.js";
import { parseDuration } from "./jwt-config.js";

const DAY_SECONDS = 86_400;
const DURATION_UNITS = /[dhm]$/;

export const SESSION_LIMITS = {
    idleTtlSeconds: { min: 3600, max: 90 * DAY_SECONDS },
    absoluteTtlSeconds: { max: 365 * DAY_SECONDS },
    reuseGraceSeconds: { min: 0, max: 60, default: DEFAULT_SESSION_CONFIG.reuseGraceMs / 1000 },
    maxSessionsPerUser: { min: 1, max: 50, default: DEFAULT_SESSION_CONFIG.maxSessionsPerUser },
    rateLimitMax: { min: 1, max: 1000, default: DEFAULT_REFRESH_RATE_LIMIT_CONFIG.maxAttempts },
    rateLimitWindowSeconds: { min: 10, max: 86_400, default: DEFAULT_REFRESH_RATE_LIMIT_CONFIG.windowSeconds },
} as const;

function readLifetime(env: NodeJS.ProcessEnv, name: string, fallbackMs: number): number {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallbackMs / 1000;
    const seconds = DURATION_UNITS.test(raw) ? parseDuration(raw) : undefined;
    if (seconds === undefined) throw new ConfigError(name, "must be a duration such as 90m, 12h or 7d");
    return seconds;
}

export function loadSessionConfig(env: NodeJS.ProcessEnv): SessionConfig {
    const idle = readLifetime(env, "REFRESH_TOKEN_IDLE_TTL", DEFAULT_SESSION_CONFIG.idleTtlMs);
    const { min: idleMin, max: idleMax } = SESSION_LIMITS.idleTtlSeconds;
    if (idle < idleMin || idle > idleMax) {
        throw new ConfigError("REFRESH_TOKEN_IDLE_TTL", "must be between 1h and 90d");
    }
    const absolute = readLifetime(env, "REFRESH_TOKEN_ABSOLUTE_TTL", DEFAULT_SESSION_CONFIG.absoluteTtlMs);
    if (absolute < idle || absolute > SESSION_LIMITS.absoluteTtlSeconds.max) {
        throw new ConfigError("REFRESH_TOKEN_ABSOLUTE_TTL", "must be between REFRESH_TOKEN_IDLE_TTL and 365d");
    }
    const grace = SESSION_LIMITS.reuseGraceSeconds;
    const sessions = SESSION_LIMITS.maxSessionsPerUser;
    return {
        idleTtlMs: idle * 1000,
        absoluteTtlMs: absolute * 1000,
        reuseGraceMs: readInteger(env, "REFRESH_REUSE_GRACE_SECONDS", grace.default, grace.min, grace.max) * 1000,
        maxSessionsPerUser: readInteger(
            env,
            "REFRESH_MAX_SESSIONS_PER_USER",
            sessions.default,
            sessions.min,
            sessions.max,
        ),
    };
}

export function loadRefreshRateLimitConfig(env: NodeJS.ProcessEnv): RefreshRateLimitConfig {
    const { rateLimitMax, rateLimitWindowSeconds } = SESSION_LIMITS;
    return {
        maxAttempts: readInteger(
            env,
            "REFRESH_RATE_LIMIT_MAX",
            rateLimitMax.default,
            rateLimitMax.min,
            rateLimitMax.max,
        ),
        windowSeconds: readInteger(
            env,
            "REFRESH_RATE_LIMIT_WINDOW_SECONDS",
            rateLimitWindowSeconds.default,
            rateLimitWindowSeconds.min,
            rateLimitWindowSeconds.max,
        ),
    };
}

export interface CookieConfig {
    secure: boolean;
    allowCredentials: boolean;
}

export function loadCookieConfig(env: NodeJS.ProcessEnv): CookieConfig {
    const production = (env.NODE_ENV ?? "").trim().toLowerCase() === "production";
    return {
        secure: readBoolean(env, "REFRESH_COOKIE_SECURE", production),
        allowCredentials: readBoolean(env, "CORS_ALLOW_CREDENTIALS", false),
    };
}
