import { DEFAULT_LOGIN_RATE_LIMIT_CONFIG, type LoginRateLimitConfig } from "../../application/login-throttle.js";
import { readInteger } from "../persistence-config.js";

export const LOGIN_RATE_LIMITS = {
    maxAttempts: { min: 1, max: 100, default: DEFAULT_LOGIN_RATE_LIMIT_CONFIG.maxAttempts },
    maxAttemptsPerIp: { min: 1, max: 1000, default: DEFAULT_LOGIN_RATE_LIMIT_CONFIG.maxAttemptsPerIp },
    windowSeconds: { min: 10, max: 86400, default: DEFAULT_LOGIN_RATE_LIMIT_CONFIG.windowSeconds },
} as const;

export function loadLoginRateLimitConfig(env: NodeJS.ProcessEnv): LoginRateLimitConfig {
    const { maxAttempts, maxAttemptsPerIp, windowSeconds } = LOGIN_RATE_LIMITS;
    return {
        maxAttempts: readInteger(env, "LOGIN_RATE_LIMIT_MAX", maxAttempts.default, maxAttempts.min, maxAttempts.max),
        maxAttemptsPerIp: readInteger(
            env,
            "LOGIN_RATE_LIMIT_IP_MAX",
            maxAttemptsPerIp.default,
            maxAttemptsPerIp.min,
            maxAttemptsPerIp.max,
        ),
        windowSeconds: readInteger(
            env,
            "LOGIN_RATE_LIMIT_WINDOW_SECONDS",
            windowSeconds.default,
            windowSeconds.min,
            windowSeconds.max,
        ),
    };
}
