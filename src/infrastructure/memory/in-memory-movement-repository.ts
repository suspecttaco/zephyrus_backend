import type { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import { PersistenceError, UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    IMovementRepository,
    IncomingTransferSearchQuery,
    MovementListFilter,
    MovementSearchQuery,
    MovementSortField,
    MovementTotals,
    MovementsByAccountsQuery,
} from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { stripAccents } from "../../domain/search-text.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Record<MovementSortField, (movement: Movement) => string | number> = {
    id: (movement) => movement.id,
    date: (movement) => movement.date.getTime(),
    amountInCents: (movement) => movement.amount.amountInCents,
    createdAt: (movement) => movement.createdAt.getTime(),
};

function matchesFilter(movement: Movement, filter: MovementListFilter): boolean {
    if (filter.type !== undefined && movement.type !== filter.type) return false;
    if (filter.category !== undefined && movement.category !== filter.category) return false;
    if (filter.from !== undefined && movement.date.getTime() < filter.from.getTime()) return false;
    if (filter.to !== undefined && movement.date.getTime() >= filter.to.getTime()) return false;
    if (filter.q !== undefined && !matchesText(movement.description, filter.q)) return false;
    return true;
}

function matchesText(description: string, q: string): boolean {
    const needle = stripAccents(q).toLowerCase();
    return needle !== "" && stripAccents(description).toLowerCase().includes(needle);
}

export class InMemoryMovementRepository implements IMovementRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Movement>();

    findById(id: string): Promise<Movement | null> {
        return Promise.resolve(this.store.get(id) ?? null);
    }

    findByAccount(accountId: string): Promise<Movement[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((movement) => movement.accountId === accountId || movement.destinationAccountId === accountId),
        );
    }

    search(accountId: string, query: MovementSearchQuery): Promise<Page<Movement>> {
        const matching = this.store
            .values()
            .filter(
                (movement) =>
                    (movement.accountId === accountId || movement.destinationAccountId === accountId) &&
                    matchesFilter(movement, query),
            );
        const ordered = sortedBy(matching, SORT_KEYS[query.sortBy ?? "date"], query.order ?? "desc");
        return Promise.resolve(paginate(ordered, query));
    }

    searchByAccounts(accountIds: readonly string[], query: MovementsByAccountsQuery): Promise<Page<Movement>> {
        const matching = this.inAccounts(accountIds).filter((movement) => matchesFilter(movement, query));
        const ordered = sortedBy(matching, SORT_KEYS[query.sortBy ?? "date"], query.order ?? "desc");
        return Promise.resolve(paginate(ordered, query));
    }

    totals(accountIds: readonly string[], filter: MovementListFilter): Promise<MovementTotals> {
        const totals: MovementTotals = {
            incomeInCents: 0,
            expenseInCents: 0,
            transferInCents: 0,
            incomeCount: 0,
            expenseCount: 0,
            transferCount: 0,
        };
        for (const movement of this.inAccounts(accountIds)) {
            if (!matchesFilter(movement, filter)) continue;
            const cents = movement.amount.amountInCents;
            if (movement.type === MovementType.INCOME) {
                totals.incomeInCents += cents;
                totals.incomeCount += 1;
            } else if (movement.type === MovementType.EXPENSE) {
                totals.expenseInCents += cents;
                totals.expenseCount += 1;
            } else {
                totals.transferInCents += cents;
                totals.transferCount += 1;
            }
        }
        for (const sum of [totals.incomeInCents, totals.expenseInCents, totals.transferInCents]) {
            if (!Number.isSafeInteger(sum)) {
                return Promise.reject(new PersistenceError("aggregated amount is outside the safe integer range"));
            }
        }
        return Promise.resolve(totals);
    }

    findByAccountsInBand(
        accountIds: readonly string[],
        from: Date,
        toExclusive: Date,
        limit: number,
    ): Promise<Movement[]> {
        const inBand = this.inAccounts(accountIds).filter((movement) =>
            matchesFilter(movement, { from, to: toExclusive }),
        );
        return Promise.resolve(sortedBy(inBand, SORT_KEYS.date, "asc").slice(0, limit));
    }

    private inAccounts(accountIds: readonly string[]): Movement[] {
        const wanted = new Set(accountIds);
        return this.store
            .values()
            .filter(
                (movement) =>
                    wanted.has(movement.accountId) ||
                    (movement.destinationAccountId !== null && wanted.has(movement.destinationAccountId)),
            );
    }

    searchIncomingTransfers(accountId: string, query: IncomingTransferSearchQuery): Promise<Page<Movement>> {
        const matching = this.store.values().filter((movement) => {
            if (movement.type !== MovementType.TRANSFER || movement.destinationAccountId !== accountId) return false;
            if (query.from !== undefined && movement.date.getTime() < query.from.getTime()) return false;
            if (query.to !== undefined && movement.date.getTime() >= query.to.getTime()) return false;
            return true;
        });
        const ordered = sortedBy(matching, SORT_KEYS[query.sortBy ?? "date"], query.order ?? "desc");
        return Promise.resolve(paginate(ordered, query));
    }

    findIdsByCollectionIds(collectionIds: readonly string[]): Promise<Map<string, string>> {
        const wanted = new Set(collectionIds);
        const found = new Map<string, string>();
        for (const movement of this.store.values()) {
            if (movement.debtCollectionId !== null && wanted.has(movement.debtCollectionId)) {
                found.set(movement.debtCollectionId, movement.id);
            }
        }
        return Promise.resolve(found);
    }

    findByRecurringPayment(paymentId: string): Promise<Movement[]> {
        return Promise.resolve(this.store.values().filter((movement) => movement.recurringPaymentId === paymentId));
    }

    findByInstallmentPurchase(purchaseId: string): Promise<Movement[]> {
        return Promise.resolve(this.store.values().filter((movement) => movement.installmentPurchaseId === purchaseId));
    }

    save(movement: Movement): Promise<void> {
        if (movement.recurringPaymentId !== null && this.hasOccurrence(movement)) {
            return Promise.reject(new UniqueConstraintViolationError("recurring occurrence already confirmed"));
        }
        if (movement.installmentNumber !== null && this.hasInstallmentNumber(movement)) {
            return Promise.reject(new UniqueConstraintViolationError("installment number already charged"));
        }
        this.store.set(movement.id, movement);
        return Promise.resolve();
    }

    private hasOccurrence(movement: Movement): boolean {
        const occurrence = movement.occurrenceDate;
        return this.store
            .values()
            .some(
                (other) =>
                    other.id !== movement.id &&
                    other.recurringPaymentId === movement.recurringPaymentId &&
                    other.occurrenceDate?.year === occurrence?.year &&
                    other.occurrenceDate?.month === occurrence?.month &&
                    other.occurrenceDate?.day === occurrence?.day,
            );
    }

    private hasInstallmentNumber(movement: Movement): boolean {
        return this.store
            .values()
            .some(
                (other) =>
                    other.id !== movement.id &&
                    other.installmentPurchaseId === movement.installmentPurchaseId &&
                    other.installmentNumber === movement.installmentNumber,
            );
    }

    delete(id: string): Promise<void> {
        this.store.remove(id);
        return Promise.resolve();
    }

    deleteByAccounts(accountIds: readonly string[], scope: "collections" | "all"): Promise<void> {
        for (const movement of this.inAccounts(accountIds)) {
            if (scope === "all" || movement.debtCollectionId !== null) this.store.remove(movement.id);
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
