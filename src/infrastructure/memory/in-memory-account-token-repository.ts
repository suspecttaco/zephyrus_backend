import type { AccountToken, AccountTokenPurpose } from "../../domain/entities/account-token.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { IAccountTokenRepository } from "../../domain/repositories/account-token-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import type { RetentionSource } from "./retention-source.js";

export class InMemoryAccountTokenRepository implements IAccountTokenRepository, SnapshotCapable {
    private readonly store = new MemoryStore<AccountToken>();

    // Fuera del snapshot: un rollback no puede devolver intentos.
    private readonly attempts = new Map<string, number>();

    readonly retention: RetentionSource<AccountToken> = {
        rows: () => this.store.values(),
        remove: (rows) => {
            for (const row of rows) this.store.remove(row.id);
        },
    };

    insert(token: AccountToken): Promise<void> {
        if (this.store.values().some((row) => row.tokenHash === token.tokenHash)) {
            return Promise.reject(new UniqueConstraintViolationError("account token hash already exists"));
        }
        this.store.set(token.id, { ...token });
        return Promise.resolve();
    }

    findByHash(tokenHash: string): Promise<AccountToken | null> {
        const row = this.store.values().find((token) => token.tokenHash === tokenHash);
        return Promise.resolve(row ? this.read(row) : null);
    }

    consume(tokenHash: string, purpose: AccountTokenPurpose, now: Date): Promise<AccountToken | null> {
        const row = this.store.values().find((token) => token.tokenHash === tokenHash);
        if (row?.purpose !== purpose || row.usedAt !== null || row.expiresAt <= now) return Promise.resolve(null);
        const used = { ...row, usedAt: now };
        this.store.set(row.id, used);
        return Promise.resolve(this.read(used));
    }

    registerAttempt(
        userId: string,
        purpose: AccountTokenPurpose,
        now: Date,
        maxAttempts: number,
    ): Promise<AccountToken | null> {
        const latest = this.store
            .values()
            .filter((row) => row.userId === userId && row.purpose === purpose)
            .filter((row) => row.usedAt === null && row.expiresAt > now)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .at(0);
        if (!latest) return Promise.resolve(null);
        const spent = this.read(latest).attempts;
        if (spent >= maxAttempts) return Promise.resolve(null);
        this.attempts.set(latest.id, spent + 1);
        return Promise.resolve(this.read(latest));
    }

    consumeById(id: string, now: Date): Promise<AccountToken | null> {
        const row = this.store.get(id);
        if (row?.usedAt !== null || row.expiresAt <= now) return Promise.resolve(null);
        const used = { ...row, usedAt: now };
        this.store.set(id, used);
        return Promise.resolve(this.read(used));
    }

    invalidate(userId: string, at: Date, purpose?: AccountTokenPurpose): Promise<void> {
        for (const row of this.store.values()) {
            if (row.userId !== userId || row.usedAt !== null) continue;
            if (purpose === undefined || row.purpose === purpose) this.store.set(row.id, { ...row, usedAt: at });
        }
        return Promise.resolve();
    }

    deleteByUser(userId: string): Promise<void> {
        for (const row of this.store.values()) {
            if (row.userId === userId) this.store.remove(row.id);
        }
        return Promise.resolve();
    }

    deleteExpired(before: Date, limit: number): Promise<number> {
        const expired = this.store
            .values()
            .filter((row) => row.expiresAt < before)
            .slice(0, limit);
        for (const row of expired) this.store.remove(row.id);
        return Promise.resolve(expired.length);
    }

    private read(row: AccountToken): AccountToken {
        return { ...row, attempts: this.attempts.get(row.id) ?? row.attempts };
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
