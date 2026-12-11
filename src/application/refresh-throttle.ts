import { TooManyAttemptsError } from "../domain/errors.js";
import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";
import type { RefreshRateLimitConfig } from "./session-config.js";

const KEY_PREFIX = "auth:refresh:i:";

export class RefreshThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: RefreshRateLimitConfig,
    ) {}

    async assertAllowed(ip: string): Promise<void> {
        let retryAfterMs = 0;
        try {
            const window = await this.store.read(this.key(ip));
            if (window.ttlMs > 0 && window.count >= this.config.maxAttempts) retryAfterMs = window.ttlMs;
        } catch {
            return;
        }
        if (retryAfterMs > 0) {
            const seconds = Math.ceil(retryAfterMs / 1000);
            throw new TooManyAttemptsError(Math.min(Math.max(seconds, 1), this.config.windowSeconds));
        }
    }

    async recordFailure(ip: string): Promise<void> {
        try {
            await this.store.increment(this.key(ip), this.config.windowSeconds * 1000);
        } catch {
            // Disponibilidad antes que bloqueo, igual que el límite del login.
        }
    }

    private key(ip: string): string {
        return `${KEY_PREFIX}${attemptDigest(ip)}`;
    }
}
