import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";

export interface MemberEmailRateLimitConfig {
    maxPerUser: number;
    maxPerIp: number;
}

export const DEFAULT_MEMBER_EMAIL_RATE_LIMIT_CONFIG: MemberEmailRateLimitConfig = {
    maxPerUser: 20,
    maxPerIp: 60,
};

const WINDOW_MS = 3_600_000;
const KEY_PREFIX = "groups:member-email:";

export class MemberEmailThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: MemberEmailRateLimitConfig = DEFAULT_MEMBER_EMAIL_RATE_LIMIT_CONFIG,
    ) {}

    // Cuenta la solicitud y devuelve 0 si se permite, o los segundos a esperar. Un fallo del almacén deja pasar.
    async consume(userId: string, ip: string): Promise<number> {
        try {
            const [byUser, byIp] = await Promise.all([
                this.store.increment(`${KEY_PREFIX}u:${attemptDigest(userId)}`, WINDOW_MS),
                this.store.increment(`${KEY_PREFIX}i:${attemptDigest(ip)}`, WINDOW_MS),
            ]);
            const waitMs = Math.max(
                byUser.count > this.config.maxPerUser ? byUser.ttlMs : 0,
                byIp.count > this.config.maxPerIp ? byIp.ttlMs : 0,
            );
            return Math.ceil(waitMs / 1000);
        } catch {
            return 0;
        }
    }
}
