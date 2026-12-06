import { randomBytes } from "node:crypto";
import type { CacheGuard, CacheStore } from "../../application/cache-store.js";

export interface MemoryCacheStoreOptions {
    maxEntries: number;
    memoryTtlMs: number;
    clock?: () => number;
    maxTokens?: number;
}

interface Slot {
    value: string;
    expiresAt: number;
}

const DEFAULT_MAX_TOKENS = 10_000;
const PURGE_SCAN_LIMIT = 32;

export const newToken = (): string => randomBytes(12).toString("hex");

export class MemoryCacheStore implements CacheStore {
    private readonly entries = new Map<string, Slot>();
    private readonly tokens = new Map<string, Slot>();
    private readonly clock: () => number;
    private readonly maxTokens: number;
    private evicted = 0;

    constructor(private readonly options: MemoryCacheStoreOptions) {
        this.clock = options.clock ?? Date.now;
        this.maxTokens = Math.max(options.maxTokens ?? DEFAULT_MAX_TOKENS, options.maxEntries);
    }

    get evictions(): number {
        return this.evicted;
    }

    get size(): number {
        return this.entries.size;
    }

    token(scope: string, ttlMs: number): Promise<string> {
        const current = this.liveToken(scope);
        const value = current ?? newToken();
        this.setSlot(this.tokens, scope, value, ttlMs, this.maxTokens, false);
        return Promise.resolve(value);
    }

    get(key: string): Promise<string | undefined> {
        const slot = this.entries.get(key);
        if (slot === undefined) return Promise.resolve(undefined);
        if (slot.expiresAt <= this.clock()) {
            this.entries.delete(key);
            return Promise.resolve(undefined);
        }
        this.entries.delete(key);
        this.entries.set(key, slot);
        return Promise.resolve(slot.value);
    }

    put(key: string, value: string, ttlMs: number, guard: CacheGuard): Promise<boolean> {
        if (this.liveToken(guard.scope) !== guard.token) return Promise.resolve(false);
        // El TTL de memoria acota la obsolescencia entre procesos cuando no hay Redis compartido.
        this.setSlot(
            this.entries,
            key,
            value,
            Math.min(ttlMs, this.options.memoryTtlMs),
            this.options.maxEntries,
            true,
        );
        return Promise.resolve(true);
    }

    bump(scope: string, ttlMs: number): Promise<void> {
        this.setSlot(this.tokens, scope, newToken(), ttlMs, this.maxTokens, false);
        return Promise.resolve();
    }

    private liveToken(scope: string): string | undefined {
        const slot = this.tokens.get(scope);
        if (slot === undefined) return undefined;
        if (slot.expiresAt <= this.clock()) {
            this.tokens.delete(scope);
            return undefined;
        }
        return slot.value;
    }

    private setSlot(
        map: Map<string, Slot>,
        key: string,
        value: string,
        ttlMs: number,
        limit: number,
        countEvictions: boolean,
    ): void {
        map.delete(key);
        map.set(key, { value, expiresAt: this.clock() + ttlMs });
        if (map.size <= limit) return;
        this.purgeExpired(map);
        while (map.size > limit) {
            const oldest = map.keys().next();
            if (oldest.done) break;
            map.delete(oldest.value);
            if (countEvictions) this.evicted += 1;
        }
    }

    private purgeExpired(map: Map<string, Slot>): void {
        const now = this.clock();
        let scanned = 0;
        for (const [key, slot] of map) {
            if (scanned >= PURGE_SCAN_LIMIT) break;
            scanned += 1;
            if (slot.expiresAt <= now) map.delete(key);
        }
    }
}
