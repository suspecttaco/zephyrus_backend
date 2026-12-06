import type { TokenRevocationStore } from "./token-revocation-store.js";

export const MEMORY_REVOCATION_MAX_ENTRIES = 10_000;

export class MemoryTokenRevocationStore implements TokenRevocationStore {
    private readonly entries = new Map<string, number>();

    constructor(
        private readonly now: () => number = Date.now,
        private readonly maxEntries: number = MEMORY_REVOCATION_MAX_ENTRIES,
    ) {}

    get size(): number {
        return this.entries.size;
    }

    revoke(tokenId: string, ttlMs: number): Promise<void> {
        const current = this.entries.get(tokenId);
        if (current === undefined || current <= this.now()) {
            this.entries.delete(tokenId);
            this.makeRoom();
            this.entries.set(tokenId, this.now() + ttlMs);
        }
        return Promise.resolve();
    }

    isRevoked(tokenId: string): Promise<boolean> {
        const expiresAt = this.entries.get(tokenId);
        if (expiresAt === undefined) return Promise.resolve(false);
        if (expiresAt <= this.now()) {
            this.entries.delete(tokenId);
            return Promise.resolve(false);
        }
        return Promise.resolve(true);
    }

    // Tope duro: bajo ataque el mapa no crece sin limite; se descartan primero las revocaciones vencidas y luego las mas antiguas.
    private makeRoom(): void {
        if (this.entries.size < this.maxEntries) return;
        const now = this.now();
        for (const [key, expiresAt] of this.entries) {
            if (expiresAt <= now) this.entries.delete(key);
        }
        for (const key of this.entries.keys()) {
            if (this.entries.size < this.maxEntries) break;
            this.entries.delete(key);
        }
    }
}
