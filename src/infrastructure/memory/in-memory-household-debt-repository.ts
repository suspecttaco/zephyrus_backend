import { HouseholdDebt } from "../../domain/entities/household-debt.js";
import { HouseholdDebtStatus } from "../../domain/enums.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    HouseholdDebtAggregates,
    HouseholdDebtSearchQuery,
    HouseholdDebtSortField,
    IHouseholdDebtRepository,
} from "../../domain/repositories/household-debt-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<HouseholdDebtSortField, (debt: HouseholdDebt) => string | number>> = {
    createdAt: (debt) => debt.createdAt.getTime(),
    amountInCents: (debt) => debt.amountInCents,
    remainingInCents: (debt) => debt.remainingInCents,
};

const isNotCancelled = (debt: HouseholdDebt): boolean => debt.status !== HouseholdDebtStatus.CANCELLED;

export class InMemoryHouseholdDebtRepository implements IHouseholdDebtRepository, SnapshotCapable {
    // HouseholdDebt es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<HouseholdDebt>();

    findById(id: string): Promise<HouseholdDebt | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findByIdForUpdate(id: string): Promise<HouseholdDebt | null> {
        return this.findById(id);
    }

    search(query: HouseholdDebtSearchQuery): Promise<Page<HouseholdDebt>> {
        const groupId = query.groupId.toLowerCase();
        const viewer = query.visibleTo.userId.toLowerCase();
        const matching = this.store
            .values()
            .filter((debt) => {
                if (debt.groupId !== groupId) return false;
                const isCreditor = debt.creditorUserId === viewer;
                const isDebtor = debt.debtorUserId === viewer;
                if (!query.visibleTo.manager && !isCreditor && !isDebtor) return false;
                if (query.role === "creditor" && !isCreditor) return false;
                if (query.role === "debtor" && !isDebtor) return false;
                if (query.status !== undefined && debt.status !== query.status) return false;
                if (query.debtorId !== undefined && debt.debtorUserId !== query.debtorId.toLowerCase()) return false;
                if (query.creditorId !== undefined && debt.creditorUserId !== query.creditorId.toLowerCase()) {
                    return false;
                }
                if (query.expenseId !== undefined && debt.expenseId !== query.expenseId.toLowerCase()) return false;
                if (query.from !== undefined && debt.createdAt.getTime() < query.from.getTime()) return false;
                if (query.to !== undefined && debt.createdAt.getTime() >= query.to.getTime()) return false;
                return true;
            })
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    findByExpenseIds(expenseIds: readonly string[]): Promise<HouseholdDebt[]> {
        const wanted = new Set(expenseIds.map((id) => id.toLowerCase()));
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => wanted.has(debt.expenseId))
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
        );
    }

    sumOpenByExpense(expenseId: string): Promise<number> {
        const wanted = expenseId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => debt.expenseId === wanted && isNotCancelled(debt))
                .reduce((total, debt) => total + debt.amountInCents, 0),
        );
    }

    countOpenByGroup(groupId: string): Promise<number> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(this.store.values().filter((debt) => debt.groupId === wanted && debt.isOpen).length);
    }

    countOpenByCreditor(groupId: string, creditorUserId: string): Promise<number> {
        const group = groupId.toLowerCase();
        const creditor = creditorUserId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => debt.groupId === group && debt.creditorUserId === creditor && debt.isOpen).length,
        );
    }

    findOpenInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        const group = groupId.toLowerCase();
        const user = userId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (debt) =>
                        debt.groupId === group &&
                        debt.isOpen &&
                        (debt.creditorUserId === user || debt.debtorUserId === user),
                ),
        );
    }

    findNotCancelledInvolving(groupId: string, userId: string): Promise<HouseholdDebt[]> {
        const group = groupId.toLowerCase();
        const user = userId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (debt) =>
                        debt.groupId === group &&
                        debt.status !== HouseholdDebtStatus.CANCELLED &&
                        (debt.creditorUserId === user || debt.debtorUserId === user),
                )
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)),
        );
    }

    existsOpenForMember(groupId: string, userId: string): Promise<boolean> {
        return this.findOpenInvolving(groupId, userId).then((debts) => debts.length > 0);
    }

    existsOpenInGroup(groupId: string): Promise<boolean> {
        const group = groupId.toLowerCase();
        return Promise.resolve(this.store.values().some((debt) => debt.groupId === group && debt.isOpen));
    }

    existsForUser(userId: string): Promise<boolean> {
        const user = userId.toLowerCase();
        return Promise.resolve(
            this.store.values().some((debt) => debt.creditorUserId === user || debt.debtorUserId === user),
        );
    }

    findIdsInvolving(userId: string): Promise<string[]> {
        const wanted = userId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => debt.creditorUserId === wanted || debt.debtorUserId === wanted)
                .map((debt) => debt.id),
        );
    }

    aggregates(groupId: string): Promise<HouseholdDebtAggregates> {
        const group = groupId.toLowerCase();
        const totals: HouseholdDebtAggregates = { openInCents: 0, disputedInCents: 0 };
        for (const debt of this.store.values()) {
            if (debt.groupId !== group || !debt.isOpen) continue;
            totals.openInCents += debt.remainingInCents;
            if (debt.status === HouseholdDebtStatus.DISPUTED) totals.disputedInCents += debt.remainingInCents;
        }
        return Promise.resolve(totals);
    }

    findByIdempotencyKey(actorUserId: string, key: string): Promise<HouseholdDebt | null> {
        const actor = actorUserId.toLowerCase();
        return Promise.resolve(
            this.store.values().find((debt) => debt.createdBy === actor && debt.idempotencyKey === key) ?? null,
        );
    }

    save(debt: HouseholdDebt): Promise<void> {
        return attempt(() => {
            this.assertUnique(debt);
            const current = this.store.get(debt.id);
            // Igual que el upsert de PostgreSQL: de una deuda existente solo cambia su avance, nunca sus datos de alta.
            this.store.set(
                debt.id,
                current === undefined
                    ? debt
                    : HouseholdDebt.restore({
                          ...current.toProps(),
                          collectedInCents: debt.collectedInCents,
                          status: debt.status,
                          disputeReason: debt.disputeReason,
                          disputedAt: debt.disputedAt,
                          disputeResolution: debt.disputeResolution,
                          settledAt: debt.settledAt,
                          cancelledAt: debt.cancelledAt,
                          dueDate: debt.dueDate,
                          updatedAt: debt.updatedAt,
                      }),
            );
        });
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private assertUnique(debt: HouseholdDebt): void {
        for (const other of this.store.values()) {
            if (other.id === debt.id) continue;
            const sameKey =
                debt.idempotencyKey !== null &&
                other.createdBy === debt.createdBy &&
                other.idempotencyKey === debt.idempotencyKey;
            const sameDebtor =
                other.expenseId === debt.expenseId &&
                other.debtorUserId === debt.debtorUserId &&
                isNotCancelled(debt) &&
                isNotCancelled(other);
            if (sameKey || sameDebtor) throw new UniqueConstraintViolationError("unique constraint violated");
        }
    }
}
