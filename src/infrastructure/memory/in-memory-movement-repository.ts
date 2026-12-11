import type { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    IMovementRepository,
    IncomingTransferSearchQuery,
    MovementSearchQuery,
    MovementSortField,
} from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Record<MovementSortField, (movement: Movement) => string | number> = {
    id: (movement) => movement.id,
    date: (movement) => movement.date.getTime(),
    amountInCents: (movement) => movement.amount.amountInCents,
    createdAt: (movement) => movement.createdAt.getTime(),
};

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
        const matching = this.store.values().filter((movement) => {
            if (movement.accountId !== accountId && movement.destinationAccountId !== accountId) return false;
            if (query.type !== undefined && movement.type !== query.type) return false;
            if (query.category !== undefined && movement.category !== query.category) return false;
            if (query.from !== undefined && movement.date.getTime() < query.from.getTime()) return false;
            if (query.to !== undefined && movement.date.getTime() >= query.to.getTime()) return false;
            return true;
        });
        const ordered = sortedBy(matching, SORT_KEYS[query.sortBy ?? "date"], query.order ?? "desc");
        return Promise.resolve(paginate(ordered, query));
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

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
