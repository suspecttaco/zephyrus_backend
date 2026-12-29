import { TooManyAttemptsError } from "../domain/errors.js";
import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";
import { registerThrottleSource } from "./register-throttle.js";

export interface InvitationRateLimitConfig {
    // 0 desactiva ese freno.
    maxPerUser: number;
    maxPerIp: number;
}

export const DEFAULT_INVITATION_RATE_LIMIT_CONFIG: InvitationRateLimitConfig = { maxPerUser: 20, maxPerIp: 60 };

const WINDOW_MS = 3_600_000;
const KEY_PREFIX = "groups:invitation:";

export class InvitationThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: InvitationRateLimitConfig = DEFAULT_INVITATION_RATE_LIMIT_CONFIG,
    ) {}

    // Un fallo del almacén deja pasar.
    async assertAllowed(userId: string, ip: string): Promise<void> {
        const { maxPerUser, maxPerIp } = this.config;
        let waitMs: number;
        try {
            const waits = await Promise.all([
                this.wait(`u:${attemptDigest(userId)}`, maxPerUser),
                this.wait(`i:${attemptDigest(registerThrottleSource(ip))}`, maxPerIp),
            ]);
            waitMs = Math.max(...waits);
        } catch {
            return;
        }
        if (waitMs > 0) throw new TooManyAttemptsError(Math.ceil(waitMs / 1000));
    }

    private async wait(key: string, max: number): Promise<number> {
        if (max === 0) return 0;
        const window = await this.store.increment(`${KEY_PREFIX}${key}`, WINDOW_MS);
        return window.count > max ? window.ttlMs : 0;
    }
}
