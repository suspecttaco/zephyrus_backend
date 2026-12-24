import type { AccountCodePurpose } from "../domain/entities/account-token.js";
import { TooManyAttemptsError } from "../domain/errors.js";
import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";

export interface AccountEmailRateLimitConfig {
    maxPerAccount: number;
    maxPerIp: number;
}

export const DEFAULT_ACCOUNT_EMAIL_RATE_LIMIT_CONFIG: AccountEmailRateLimitConfig = {
    maxPerAccount: 3,
    maxPerIp: 10,
};

const COOLDOWN_MS = 60_000;
const WINDOW_MS = 3_600_000;
const DAY_MS = 86_400_000;
const KEY_PREFIX = "auth:mail:";
// Los códigos se adivinan por fuerza bruta: además del tope por hora llevan uno diario.
const MAX_CODES_PER_DAY = 10;

export class AccountEmailThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: AccountEmailRateLimitConfig = DEFAULT_ACCOUNT_EMAIL_RATE_LIMIT_CONFIG,
    ) {}

    // Cuenta la solicitud y devuelve 0 si se permite, o los segundos a esperar. Un fallo del almacén deja pasar.
    async consume(purpose: "verify" | "reset" | AccountCodePurpose, subject: string, ip: string): Promise<number> {
        const account = attemptDigest(`${purpose}\0${subject}`);
        try {
            const byIp = await this.store.increment(`${KEY_PREFIX}i:${attemptDigest(ip)}`, WINDOW_MS);
            if (byIp.count > this.config.maxPerIp) return seconds(byIp.ttlMs);
            const cooldown = await this.store.increment(`${KEY_PREFIX}c:${account}`, COOLDOWN_MS);
            if (cooldown.count > 1) return seconds(cooldown.ttlMs);
            const hourly = await this.store.increment(`${KEY_PREFIX}a:${account}`, WINDOW_MS);
            if (hourly.count > this.config.maxPerAccount) return seconds(hourly.ttlMs);
            if (purpose === "verify" || purpose === "reset") return 0;
            const daily = await this.store.increment(`${KEY_PREFIX}d:${account}`, DAY_MS);
            return daily.count > MAX_CODES_PER_DAY ? seconds(daily.ttlMs) : 0;
        } catch {
            return 0;
        }
    }

    async assertConfirmAllowed(ip: string): Promise<void> {
        let retryAfter = 0;
        try {
            const window = await this.store.read(this.confirmKey(ip));
            if (window.ttlMs > 0 && window.count >= this.config.maxPerIp) retryAfter = seconds(window.ttlMs);
        } catch {
            return;
        }
        if (retryAfter > 0) throw new TooManyAttemptsError(retryAfter);
    }

    async recordConfirmFailure(ip: string): Promise<void> {
        try {
            await this.store.increment(this.confirmKey(ip), WINDOW_MS);
        } catch {
            // Disponibilidad antes que bloqueo, igual que el límite del login.
        }
    }

    async consumeDailyQuota(cap: number): Promise<boolean> {
        try {
            const { count } = await this.store.increment(`${KEY_PREFIX}daily`, DAY_MS);
            return count <= cap;
        } catch {
            return true;
        }
    }

    private confirmKey(ip: string): string {
        return `${KEY_PREFIX}f:${attemptDigest(ip)}`;
    }
}

export async function assertConfirmAllowed(
    throttle: AccountEmailThrottle,
    audit: SecurityAuditRecorder,
    origin: { ip: string; ipAddress: string | null },
): Promise<void> {
    try {
        await throttle.assertConfirmAllowed(origin.ip);
    } catch (error) {
        await audit.record({ action: "auth.account_email_throttled", ipAddress: origin.ipAddress });
        throw error;
    }
}

function seconds(ttlMs: number): number {
    return Math.max(1, Math.ceil(ttlMs / 1000));
}
