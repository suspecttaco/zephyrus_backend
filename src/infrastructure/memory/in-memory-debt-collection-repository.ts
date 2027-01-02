import type { DebtCollection } from "../../domain/entities/debt-collection.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    DebtCollectionSearchQuery,
    IDebtCollectionRepository,
} from "../../domain/repositories/debt-collection-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

export class InMemoryDebtCollectionRepository implements IDebtCollectionRepository, SnapshotCapable {
    private readonly store = new MemoryStore<DebtCollection>();

    findById(id: string): Promise<DebtCollection | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findByIds(ids: readonly string[]): Promise<DebtCollection[]> {
        return Promise.resolve(
            ids.map((id) => this.store.get(id.toLowerCase())).filter((item): item is DebtCollection => !!item),
        );
    }

    search(query: DebtCollectionSearchQuery): Promise<Page<DebtCollection>> {
        const matching = this.store
            .values()
            .filter((collection) => collection.debtId === query.debtId)
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        return Promise.resolve(
            paginate(
                sortedBy(matching, (item) => item.createdAt.getTime(), "desc"),
                query,
            ),
        );
    }

    countByDebt(debtId: string): Promise<number> {
        return Promise.resolve(this.store.values().filter((collection) => collection.debtId === debtId).length);
    }

    findByIdempotencyKey(debtId: string, key: string): Promise<DebtCollection | null> {
        return Promise.resolve(
            this.store.values().find((item) => item.debtId === debtId && item.idempotencyKey === key) ?? null,
        );
    }

    findByDebtsAndKey(debtIds: readonly string[], key: string): Promise<DebtCollection[]> {
        const wanted = new Set(debtIds);
        return Promise.resolve(
            this.store.values().filter((item) => wanted.has(item.debtId) && item.idempotencyKey === key),
        );
    }

    save(collection: DebtCollection): Promise<void> {
        return attempt(() => {
            const clash = this.store
                .values()
                .some(
                    (other) =>
                        other.id !== collection.id &&
                        collection.idempotencyKey !== null &&
                        other.debtId === collection.debtId &&
                        other.idempotencyKey === collection.idempotencyKey,
                );
            if (clash) throw new UniqueConstraintViolationError("unique constraint violated");
            this.store.set(collection.id, collection);
        });
    }

    deleteByDebts(debtIds: readonly string[]): Promise<void> {
        const wanted = new Set(debtIds);
        for (const collection of this.store.values()) {
            if (wanted.has(collection.debtId)) this.store.remove(collection.id);
        }
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
