import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";

export const WRITE_QUOTA_WINDOW_MS = 86_400_000;
const KEY_PREFIX = "writes:";

export interface WriteQuotaUsage {
    used: number;
    limit: number;
    resetInSeconds: number;
}

export class WriteQuota {
    constructor(
        private readonly store: LoginAttemptStore,
        readonly limit: number,
    ) {}

    // Cuenta la escritura y devuelve 0 si se permite, o los segundos a esperar. Un fallo del almacén deja pasar.
    async consume(userId: string): Promise<number> {
        try {
            const window = await this.store.increment(this.key(userId), WRITE_QUOTA_WINDOW_MS);
            return window.count > this.limit ? Math.max(Math.ceil(window.ttlMs / 1000), 1) : 0;
        } catch {
            return 0;
        }
    }

    async read(userId: string): Promise<WriteQuotaUsage> {
        try {
            const window = await this.store.read(this.key(userId));
            return {
                used: Math.min(window.count, this.limit),
                limit: this.limit,
                resetInSeconds: Math.ceil(window.ttlMs / 1000),
            };
        } catch {
            return { used: 0, limit: this.limit, resetInSeconds: 0 };
        }
    }

    private key(userId: string): string {
        return `${KEY_PREFIX}${attemptDigest(userId)}`;
    }
}
