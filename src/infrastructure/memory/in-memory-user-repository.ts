import type { User } from "../../domain/entities/user.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { UserRole } from "../../domain/enums.js";
import type {
    IUserRepository,
    UserListQuery,
    UserPage,
    UserSortField,
} from "../../domain/repositories/user-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

function sortKey(user: User, field: UserSortField): string | number {
    switch (field) {
        case "createdAt":
            return user.createdAt.getTime();
        case "email":
            return user.email.toString();
        case "name":
            return user.name;
    }
}

function compareAscending(a: User, b: User, field: UserSortField): number {
    const left = sortKey(a, field);
    const right = sortKey(b, field);
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
}

export class InMemoryUserRepository implements IUserRepository, SnapshotCapable {
    private readonly store = new MemoryStore<User>();

    findById(id: string): Promise<User | null> {
        return Promise.resolve(this.store.get(id) ?? null);
    }

    findByEmail(email: string): Promise<User | null> {
        const normalized = email.trim().toLowerCase();
        return Promise.resolve(this.store.values().find((user) => user.email.toString() === normalized) ?? null);
    }

    findByGoogleSubject(subject: string): Promise<User | null> {
        return Promise.resolve(this.store.values().find((user) => user.google?.subject === subject) ?? null);
    }

    findByIds(ids: readonly string[]): Promise<User[]> {
        return Promise.resolve([...new Set(ids)].flatMap((id) => this.store.get(id) ?? []));
    }

    findActiveIds({ afterId, limit }: { afterId: string | null; limit: number }): Promise<string[]> {
        const ids = this.store
            .values()
            .filter((user) => !user.isDeleted() && (afterId === null || user.id > afterId))
            .map((user) => user.id)
            .sort();
        return Promise.resolve(ids.slice(0, limit));
    }

    save(user: User): Promise<void> {
        const duplicate = this.store
            .values()
            .some((stored) => stored.id !== user.id && stored.email.equals(user.email));
        if (duplicate) {
            return Promise.reject(new UniqueConstraintViolationError("email already registered"));
        }
        const subject = user.google?.subject;
        if (
            subject !== undefined &&
            this.store.values().some((stored) => stored.id !== user.id && stored.google?.subject === subject)
        ) {
            return Promise.reject(new UniqueConstraintViolationError("google account already linked"));
        }
        this.store.set(user.id, user);
        return Promise.resolve();
    }

    findByIdForUpdate(id: string): Promise<User | null> {
        return this.findById(id);
    }

    findByIdForQuota(id: string): Promise<User | null> {
        return this.findById(id);
    }

    updatePasswordHash(userId: string, expectedHash: string, newHash: string): Promise<boolean> {
        const user = this.store.get(userId);
        if (user?.passwordHash !== expectedHash) return Promise.resolve(false);
        this.store.set(userId, user.withPasswordHash(newHash));
        return Promise.resolve(true);
    }

    list(query: UserListQuery): Promise<UserPage> {
        const direction = query.order === "asc" ? 1 : -1;
        const sorted = this.store
            .values()
            .filter((user) => !user.isDeleted())
            .sort(
                (a, b) => compareAscending(a, b, query.sortBy) * direction || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
            );
        const start = (query.page - 1) * query.limit;
        return Promise.resolve({ items: sorted.slice(start, start + query.limit), total: sorted.length });
    }

    delete(id: string): Promise<void> {
        this.store.remove(id);
        return Promise.resolve();
    }

    // Sin bloqueo de filas en memoria: la exclusión la da MemoryUnitOfWork serializando las transacciones.
    lockIdsByRole(role: UserRole): Promise<string[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((user) => user.role === role)
                .map((user) => user.id)
                .sort(),
        );
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
