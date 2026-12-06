import type { AttemptWindow, LoginAttemptStore } from "./login-attempt-store.js";

export const MEMORY_STORE_MAX_KEYS = 10_000;

interface Entry {
    count: number;
    expiresAt: number;
}

export class MemoryLoginAttemptStore implements LoginAttemptStore {
    private readonly entries = new Map<string, Entry>();

    constructor(
        private readonly now: () => number = Date.now,
        private readonly maxKeys: number = MEMORY_STORE_MAX_KEYS,
    ) {}

    get size(): number {
        return this.entries.size;
    }

    read(key: string): Promise<AttemptWindow> {
        const entry = this.live(key);
        return Promise.resolve(
            entry ? { count: entry.count, ttlMs: entry.expiresAt - this.now() } : { count: 0, ttlMs: 0 },
        );
    }

    increment(key: string, windowMs: number): Promise<AttemptWindow> {
        let entry = this.live(key);
        if (!entry) {
            this.makeRoom();
            entry = { count: 0, expiresAt: this.now() + windowMs };
            this.entries.set(key, entry);
        }
        entry.count += 1;
        return Promise.resolve({ count: entry.count, ttlMs: entry.expiresAt - this.now() });
    }

    remove(key: string): Promise<void> {
        this.entries.delete(key);
        return Promise.resolve();
    }

    private live(key: string): Entry | undefined {
        const entry = this.entries.get(key);
        if (entry && entry.expiresAt <= this.now()) {
            this.entries.delete(key);
            return undefined;
        }
        return entry;
    }

    // Tope duro: bajo ataque el mapa no crece sin límite; se descartan primero las ventanas vencidas y luego las más antiguas.
    private makeRoom(): void {
        if (this.entries.size < this.maxKeys) return;
        const now = this.now();
        for (const [key, entry] of this.entries) {
            if (entry.expiresAt <= now) this.entries.delete(key);
        }
        for (const key of this.entries.keys()) {
            if (this.entries.size < this.maxKeys) break;
            this.entries.delete(key);
        }
    }
}
