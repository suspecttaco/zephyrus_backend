import type { HouseholdDebtCollection } from "../../domain/entities/household-debt-collection.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    HouseholdDebtCollectionSearchQuery,
    IHouseholdDebtCollectionRepository,
} from "../../domain/repositories/household-debt-collection-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

export class InMemoryHouseholdDebtCollectionRepository implements IHouseholdDebtCollectionRepository, SnapshotCapable {
    private readonly store = new MemoryStore<HouseholdDebtCollection>();

    search(query: HouseholdDebtCollectionSearchQuery): Promise<Page<HouseholdDebtCollection>> {
        const matching = this.store
            .values()
            .filter((collection) => collection.debtId === query.debtId.toLowerCase())
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        return Promise.resolve(
            paginate(
                sortedBy(matching, (item) => item.createdAt.getTime(), "desc"),
                query,
            ),
        );
    }

    countByDebt(debtId: string): Promise<number> {
        const wanted = debtId.toLowerCase();
        return Promise.resolve(this.store.values().filter((collection) => collection.debtId === wanted).length);
    }

    findByGroup(groupId: string): Promise<HouseholdDebtCollection[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((collection) => collection.groupId === wanted)
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
        );
    }

    findByIdempotencyKey(debtId: string, actorUserId: string, key: string): Promise<HouseholdDebtCollection | null> {
        const debt = debtId.toLowerCase();
        const actor = actorUserId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .find((item) => item.debtId === debt && item.collectedBy === actor && item.idempotencyKey === key) ??
                null,
        );
    }

    save(collection: HouseholdDebtCollection): Promise<void> {
        return attempt(() => {
            const clash = this.store
                .values()
                .some(
                    (other) =>
                        other.id !== collection.id &&
                        collection.idempotencyKey !== null &&
                        other.debtId === collection.debtId &&
                        other.collectedBy === collection.collectedBy &&
                        other.idempotencyKey === collection.idempotencyKey,
                );
            if (clash) throw new UniqueConstraintViolationError("unique constraint violated");
            this.store.set(collection.id, collection);
        });
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
