import { attemptDigest } from "./attempt-digest.js";
import type { AttemptWindow, LoginAttemptStore } from "./login-attempt-store.js";

export interface FeedbackRateLimitConfig {
    maxPerUserHour: number;
    maxPerUserDay: number;
    maxPerIpHour: number;
}

export const DEFAULT_FEEDBACK_RATE_LIMIT_CONFIG: FeedbackRateLimitConfig = {
    maxPerUserHour: 5,
    maxPerUserDay: 20,
    maxPerIpHour: 30,
};

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const KEY_PREFIX = "feedback:";

const excess = (window: AttemptWindow, max: number): number => (window.count > max ? window.ttlMs : 0);

export class FeedbackThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: FeedbackRateLimitConfig = DEFAULT_FEEDBACK_RATE_LIMIT_CONFIG,
    ) {}

    // Cuenta el envío y devuelve 0 si se permite, o los segundos a esperar. Un fallo del almacén deja pasar.
    async consume(userId: string, ip: string): Promise<number> {
        try {
            const user = attemptDigest(userId);
            const [byHour, byIp] = await Promise.all([
                this.store.increment(`${KEY_PREFIX}u:h:${user}`, HOUR_MS),
                this.store.increment(`${KEY_PREFIX}i:${attemptDigest(ip)}`, HOUR_MS),
            ]);
            let waitMs = Math.max(excess(byHour, this.config.maxPerUserHour), excess(byIp, this.config.maxPerIpHour));
            const dayKey = `${KEY_PREFIX}u:d:${user}`;
            if (waitMs === 0) {
                const byDay = await this.store.increment(dayKey, DAY_MS);
                waitMs = excess(byDay, this.config.maxPerUserDay);
            } else {
                // Rechazado por la hora: se consulta el día sin gastarlo, para no anunciar una espera que no bastaría.
                const byDay = await this.store.read(dayKey);
                if (byDay.count >= this.config.maxPerUserDay) waitMs = Math.max(waitMs, byDay.ttlMs);
            }
            return Math.ceil(waitMs / 1000);
        } catch {
            return 0;
        }
    }
}
