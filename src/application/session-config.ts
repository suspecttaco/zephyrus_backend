export interface SessionConfig {
    idleTtlMs: number;
    absoluteTtlMs: number;
    reuseGraceMs: number;
    maxSessionsPerUser: number;
}

const DAY_MS = 86_400_000;

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
    idleTtlMs: 7 * DAY_MS,
    absoluteTtlMs: 30 * DAY_MS,
    reuseGraceMs: 10_000,
    maxSessionsPerUser: 10,
};

export interface RefreshRateLimitConfig {
    maxAttempts: number;
    windowSeconds: number;
}

export const DEFAULT_REFRESH_RATE_LIMIT_CONFIG: RefreshRateLimitConfig = {
    maxAttempts: 30,
    windowSeconds: 900,
};
