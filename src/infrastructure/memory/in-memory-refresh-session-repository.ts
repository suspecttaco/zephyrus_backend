import type { RefreshRevocationReason, RefreshSession } from "../../domain/entities/refresh-session.js";
import { BusinessConflictError, NotFoundError, UniqueConstraintViolationError } from "../../domain/errors.js";
import type { ActiveFamily, IRefreshSessionRepository } from "../../domain/repositories/refresh-session-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import type { RetentionSource } from "./retention-source.js";

export class InMemoryRefreshSessionRepository implements IRefreshSessionRepository, SnapshotCapable {
    // RefreshSession es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<RefreshSession>();

    readonly retention: RetentionSource<RefreshSession> = {
        rows: () => this.store.values(),
        remove: (rows) => {
            for (const row of rows) this.store.remove(row.id);
        },
    };

    insert(session: RefreshSession): Promise<void> {
        const rows = this.store.values();
        if (rows.some((row) => row.tokenHash === session.tokenHash)) {
            return Promise.reject(new UniqueConstraintViolationError("refresh token hash already exists"));
        }
        if (session.parentId !== null && rows.some((row) => row.parentId === session.parentId)) {
            return Promise.reject(new UniqueConstraintViolationError("refresh token already has a child"));
        }
        this.store.set(session.id, session);
        return Promise.resolve();
    }

    // La exclusión la da MemoryUnitOfWork, que ejecuta una transacción a la vez.
    findByHashForUpdate(tokenHash: string): Promise<RefreshSession | null> {
        return Promise.resolve(this.store.values().find((row) => row.tokenHash === tokenHash) ?? null);
    }

    markUsed(id: string, usedAt: Date): Promise<void> {
        const row = this.store.get(id);
        if (!row) return Promise.reject(new NotFoundError("refresh session not found"));
        if (row.isUsed()) return Promise.reject(new BusinessConflictError("refresh token already used"));
        this.store.set(id, row.consume(usedAt));
        return Promise.resolve();
    }

    latestOfFamily(familyId: string): Promise<RefreshSession | null> {
        return Promise.resolve(this.leafOf(this.store.values().filter((row) => row.familyId === familyId)));
    }

    revokeFamily(familyId: string, reason: RefreshRevocationReason, at: Date): Promise<void> {
        for (const row of this.store.values()) {
            if (row.familyId === familyId) this.store.set(row.id, row.revoke(reason, at));
        }
        return Promise.resolve();
    }

    revokeAllForUser(userId: string, reason: RefreshRevocationReason, at: Date): Promise<RefreshSession[]> {
        const owned = this.store.values().filter((row) => row.userId === userId);
        const alive = new Set(owned.filter((row) => !row.isRevoked()).map((row) => row.familyId));
        for (const row of owned) {
            if (alive.has(row.familyId)) this.store.set(row.id, row.revoke(reason, at));
        }
        const result: RefreshSession[] = [];
        for (const familyId of alive) {
            const leaf = this.leafOf(this.store.values().filter((row) => row.familyId === familyId));
            if (leaf) result.push(leaf);
        }
        return Promise.resolve(result);
    }

    activeFamilies(userId: string, now: Date): Promise<ActiveFamily[]> {
        const owned = this.store.values().filter((row) => row.userId === userId);
        const parents = new Set(owned.map((row) => row.parentId));
        return Promise.resolve(
            owned
                .filter((row) => !parents.has(row.id) && !row.isRevoked() && !row.isExpired(now))
                .map((row) => ({ familyId: row.familyId, startedAt: row.familyStartedAt }))
                .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || (a.familyId < b.familyId ? -1 : 1)),
        );
    }

    findByAccessTokenId(userId: string, accessTokenId: string): Promise<RefreshSession | null> {
        return Promise.resolve(
            this.store.values().find((row) => row.userId === userId && row.accessTokenId === accessTokenId) ?? null,
        );
    }

    deleteByUser(userId: string): Promise<void> {
        for (const row of this.store.values()) {
            if (row.userId === userId) this.store.remove(row.id);
        }
        return Promise.resolve();
    }

    deleteExpired(before: Date, limit: number, userId?: string): Promise<number> {
        const expired = this.store
            .values()
            .filter(
                (row) => row.expiresAt.getTime() < before.getTime() && (userId === undefined || row.userId === userId),
            )
            .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || (a.id < b.id ? -1 : 1))
            .slice(0, limit);
        for (const row of expired) this.store.remove(row.id);
        return Promise.resolve(expired.length);
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private leafOf(family: RefreshSession[]): RefreshSession | null {
        const parents = new Set(family.map((row) => row.parentId));
        const leaves = family.filter((row) => !parents.has(row.id));
        return leaves.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).at(0) ?? null;
    }
}
