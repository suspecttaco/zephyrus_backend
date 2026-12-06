import { createHash } from "node:crypto";
import { TooManyAttemptsError } from "../domain/errors.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";

export interface LoginRateLimitConfig {
    maxAttempts: number;
    maxAttemptsPerIp: number;
    windowSeconds: number;
}

export const DEFAULT_LOGIN_RATE_LIMIT_CONFIG: LoginRateLimitConfig = {
    maxAttempts: 5,
    maxAttemptsPerIp: 20,
    windowSeconds: 900,
};

const KEY_PREFIX = "auth:login:";

function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export class LoginThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: LoginRateLimitConfig,
    ) {}

    async assertAllowed(email: string, ip: string): Promise<void> {
        let retryAfterMs = 0;
        try {
            const [pair, byIp] = await Promise.all([
                this.store.read(this.pairKey(email, ip)),
                this.store.read(this.ipKey(ip)),
            ]);
            if (pair.ttlMs > 0 && pair.count >= this.config.maxAttempts) retryAfterMs = pair.ttlMs;
            if (byIp.ttlMs > 0 && byIp.count >= this.config.maxAttemptsPerIp)
                retryAfterMs = Math.max(retryAfterMs, byIp.ttlMs);
        } catch {
            return;
        }
        if (retryAfterMs > 0) {
            const seconds = Math.ceil(retryAfterMs / 1000);
            throw new TooManyAttemptsError(Math.min(Math.max(seconds, 1), this.config.windowSeconds));
        }
    }

    async recordFailure(email: string, ip: string): Promise<void> {
        const windowMs = this.config.windowSeconds * 1000;
        try {
            await Promise.all([
                this.store.increment(this.pairKey(email, ip), windowMs),
                this.store.increment(this.ipKey(ip), windowMs),
            ]);
        } catch {
            // Disponibilidad antes que bloqueo: un fallo del almacén no debe tumbar el login.
        }
    }

    async reset(email: string, ip: string): Promise<void> {
        try {
            await this.store.remove(this.pairKey(email, ip));
        } catch {
            // Un fallo del almacen no debe romper un login ya valido.
        }
    }

    private pairKey(email: string, ip: string): string {
        return `${KEY_PREFIX}u:${digest(`${email}\0${ip}`)}`;
    }

    private ipKey(ip: string): string {
        return `${KEY_PREFIX}i:${digest(ip)}`;
    }
}
