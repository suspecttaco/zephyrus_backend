import { lineLogger } from "../../application/logging/logger.js";
import type { Logger } from "../../application/logging/logger.js";
import type { CacheGuard, CacheStore } from "../../application/cache-store.js";

export interface PrimaryCacheStore extends CacheStore {
    bumpEpoch(ttlMs: number): Promise<void>;
}

export interface FallbackCacheStoreDeps {
    primary?: PrimaryCacheStore;
    fallback: CacheStore;
    isPrimaryUp: () => boolean;
    warn?: (message: string) => void;
    onError?: () => void;
    now?: () => number;
}

export const MAX_PENDING_SCOPES = 1024;
export const PRIMARY_RETRY_COOLDOWN_MS = 1000;

const PRIMARY = "r-";
const MEMORY = "m-";
const ORIGIN_IN_KEY = /:([rm])-/;

export class FallbackCacheStore implements CacheStore {
    private degraded = false;
    private readonly pending = new Map<string, number>();
    private pendingEpochTtlMs: number | undefined;
    private retryAt = 0;
    private readonly now: () => number;
    private readonly logger: Logger;

    constructor(private readonly deps: FallbackCacheStoreDeps) {
        this.now = deps.now ?? Date.now;
        this.logger = lineLogger(deps.warn);
    }

    mode(): "redis" | "memory" {
        const healthy = !this.degraded && !this.hasPending();
        return this.deps.primary !== undefined && this.deps.isPrimaryUp() && healthy ? "redis" : "memory";
    }

    async token(scope: string, ttlMs: number): Promise<string> {
        const primary = await this.usablePrimary();
        if (primary) {
            try {
                const token = await primary.token(scope, ttlMs);
                this.recover();
                return PRIMARY + token;
            } catch {
                this.degrade();
            }
        }
        return MEMORY + (await this.deps.fallback.token(scope, ttlMs));
    }

    async get(key: string): Promise<string | undefined> {
        const origin = ORIGIN_IN_KEY.exec(key)?.[1];
        if (origin === "m") return this.deps.fallback.get(key);
        if (origin !== "r") return undefined;
        const primary = await this.usablePrimary();
        if (!primary) return undefined;
        try {
            return await primary.get(key);
        } catch {
            this.degrade();
            return undefined;
        }
    }

    async put(key: string, value: string, ttlMs: number, guard: CacheGuard): Promise<boolean> {
        if (guard.token.startsWith(MEMORY)) {
            return this.deps.fallback.put(key, value, ttlMs, { ...guard, token: guard.token.slice(MEMORY.length) });
        }
        if (!guard.token.startsWith(PRIMARY)) return false;
        const primary = await this.usablePrimary();
        if (!primary) return false;
        try {
            return await primary.put(key, value, ttlMs, { ...guard, token: guard.token.slice(PRIMARY.length) });
        } catch {
            this.degrade();
            return false;
        }
    }

    async bump(scope: string, ttlMs: number): Promise<void> {
        await this.deps.fallback.bump(scope, ttlMs);
        const { primary } = this.deps;
        if (!primary) return;
        if (!this.canTryPrimary()) {
            this.markPending(scope, ttlMs);
            this.degrade(false);
            return;
        }
        try {
            await primary.bump(scope, ttlMs);
        } catch {
            this.markPending(scope, ttlMs);
            this.degrade();
        }
    }

    // Tras un fallo (p. ej. Redis colgado, que el cliente aún marca como up) se deja de intentar un tiempo:
    // sin esto cada petición pagaría el timeout completo del comando.
    private canTryPrimary(): boolean {
        return this.deps.isPrimaryUp() && this.now() >= this.retryAt;
    }

    private hasPending(): boolean {
        return this.pending.size > 0 || this.pendingEpochTtlMs !== undefined;
    }

    private markPending(scope: string, ttlMs: number): void {
        if (this.pendingEpochTtlMs !== undefined) return;
        this.pending.set(scope, ttlMs);
        if (this.pending.size > MAX_PENDING_SCOPES) {
            this.pending.clear();
            this.pendingEpochTtlMs = ttlMs;
        }
    }

    // Si Redis perdió una invalidación, sus entradas anteriores a la escritura siguen vivas: no se lee de él
    // hasta repetirla con éxito.
    private async usablePrimary(): Promise<PrimaryCacheStore | undefined> {
        const { primary } = this.deps;
        if (!primary) return undefined;
        if (!this.canTryPrimary()) {
            this.degrade(false);
            return undefined;
        }
        if (!this.hasPending()) return primary;
        try {
            if (this.pendingEpochTtlMs !== undefined) {
                await primary.bumpEpoch(this.pendingEpochTtlMs);
                this.pendingEpochTtlMs = undefined;
            }
            for (const [scope, ttlMs] of [...this.pending]) {
                await primary.bump(scope, ttlMs);
                this.pending.delete(scope);
            }
        } catch {
            this.degrade();
            return undefined;
        }
        return primary;
    }

    private degrade(failed = true): void {
        if (failed) {
            this.deps.onError?.();
            this.retryAt = this.now() + PRIMARY_RETRY_COOLDOWN_MS;
        }
        if (this.degraded) return;
        this.degraded = true;
        this.logger.warn("cache_fallback", { state: "degraded" });
    }

    private recover(): void {
        if (!this.degraded) return;
        this.degraded = false;
        this.logger.info("cache_fallback", { state: "recovered" });
    }
}
