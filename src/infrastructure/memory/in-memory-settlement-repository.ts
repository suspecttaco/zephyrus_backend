import { SettlementPayment } from "../../domain/entities/settlement-payment.js";
import { SettlementStatus } from "../../domain/enums.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type {
    ISettlementRepository,
    SettlementSearchQuery,
    SettlementSortField,
} from "../../domain/repositories/settlement-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sameDeletion, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<SettlementSortField, (settlement: SettlementPayment) => string | number>> = {
    id: (settlement) => settlement.id,
    amountInCents: (settlement) => settlement.amount.amountInCents,
    status: (settlement) => settlement.status,
    createdAt: (settlement) => settlement.createdAt.getTime(),
};

export class InMemorySettlementRepository implements ISettlementRepository, SnapshotCapable {
    private readonly store = new MemoryStore<SettlementPayment>();

    findById(id: string, options: ReadOptions = {}): Promise<SettlementPayment | null> {
        const settlement = this.store.get(id);
        return Promise.resolve(settlement && (options.includeDeleted || !settlement.isDeleted()) ? settlement : null);
    }

    search(query: SettlementSearchQuery): Promise<Page<SettlementPayment>> {
        const matching = this.store.values().filter((settlement) => {
            if (!query.includeDeleted && settlement.isDeleted()) return false;
            if (query.groupId !== undefined && settlement.groupId !== query.groupId) return false;
            if (query.fromUserId !== undefined && settlement.fromUserId !== query.fromUserId) return false;
            if (query.toUserId !== undefined && settlement.toUserId !== query.toUserId) return false;
            if (query.status !== undefined && settlement.status !== query.status) return false;
            if (query.statuses !== undefined && !query.statuses.includes(settlement.status)) return false;
            return true;
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "asc");
        return Promise.resolve(paginate(sorted, query));
    }

    findVerifiedByGroup(groupId: string): Promise<SettlementPayment[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (settlement) =>
                        settlement.groupId === wanted &&
                        settlement.status === SettlementStatus.VERIFIED_SETTLED &&
                        !settlement.isDeleted(),
                )
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
        );
    }

    save(settlement: SettlementPayment): Promise<void> {
        const stored = this.store.get(settlement.id);
        const next =
            stored && !sameDeletion(stored.deletedAt, settlement.deletedAt)
                ? SettlementPayment.restore({ ...settlement.toProps(), deletedAt: stored.deletedAt })
                : settlement;
        this.store.set(settlement.id, next);
        return Promise.resolve();
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        return attempt(() => {
            const stored = this.store.get(id);
            if (!stored || stored.isDeleted()) return false;
            this.store.set(id, stored.softDeleted(at));
            return true;
        });
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
