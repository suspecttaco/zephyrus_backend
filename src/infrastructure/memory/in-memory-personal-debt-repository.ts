import type { PersonalDebt } from "../../domain/entities/personal-debt.js";
import { PersonalDebtOrigin, PersonalDebtStatus } from "../../domain/enums.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IPersonalDebtRepository,
    PersonalDebtSearchQuery,
    PersonalDebtSortField,
} from "../../domain/repositories/personal-debt-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<PersonalDebtSortField, (debt: PersonalDebt) => string | number>> = {
    createdAt: (debt) => debt.createdAt.getTime(),
    date: (debt) => debt.date.getTime(),
    amountInCents: (debt) => debt.amountInCents,
    remainingInCents: (debt) => debt.remainingInCents,
};

export class InMemoryPersonalDebtRepository implements IPersonalDebtRepository, SnapshotCapable {
    // PersonalDebt es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<PersonalDebt>();

    findById(id: string): Promise<PersonalDebt | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findByIdForUpdate(id: string): Promise<PersonalDebt | null> {
        return this.findById(id);
    }

    search(query: PersonalDebtSearchQuery): Promise<Page<PersonalDebt>> {
        const owner = query.creditorUserId.toLowerCase();
        const matching = this.store
            .values()
            .filter((debt) => {
                if (debt.creditorUserId !== owner) return false;
                if (query.status !== undefined && debt.status !== query.status) return false;
                if (query.contactId !== undefined && debt.contactId !== query.contactId) return false;
                if (query.accountId !== undefined && debt.creditorAccountId !== query.accountId) return false;
                if (query.from !== undefined && debt.date.getTime() < query.from.getTime()) return false;
                if (query.to !== undefined && debt.date.getTime() >= query.to.getTime()) return false;
                return true;
            })
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    findByMovementIds(movementIds: readonly string[]): Promise<PersonalDebt[]> {
        const wanted = new Set(movementIds);
        return Promise.resolve(
            this.store.values().filter((debt) => debt.movementId !== null && wanted.has(debt.movementId)),
        );
    }

    findByPurchaseForUpdate(purchaseId: string): Promise<PersonalDebt[]> {
        return this.findByPurchase(purchaseId);
    }

    findByPurchase(purchaseId: string): Promise<PersonalDebt[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => debt.purchaseId === purchaseId)
                .sort((a, b) => (a.id < b.id ? -1 : 1)),
        );
    }

    sumOpenByMovement(movementId: string): Promise<number> {
        return Promise.resolve(
            this.sum((debt) => debt.movementId === movementId && debt.status !== PersonalDebtStatus.CANCELLED),
        );
    }

    sumOpenByPurchase(purchaseId: string): Promise<number> {
        return Promise.resolve(
            this.sum((debt) => debt.purchaseId === purchaseId && debt.status !== PersonalDebtStatus.CANCELLED),
        );
    }

    findOpenByPurchaseAndContact(purchaseId: string, contactId: string): Promise<PersonalDebt | null> {
        return Promise.resolve(
            this.store
                .values()
                .find(
                    (debt) =>
                        debt.purchaseId === purchaseId &&
                        debt.contactId === contactId &&
                        debt.status !== PersonalDebtStatus.CANCELLED,
                ) ?? null,
        );
    }

    countOpenByCreditor(creditorUserId: string): Promise<number> {
        const owner = creditorUserId.toLowerCase();
        return Promise.resolve(
            this.store.values().filter((debt) => debt.creditorUserId === owner && debt.isActive).length,
        );
    }

    // La exclusión la da MemoryUnitOfWork, que ejecuta una transacción a la vez.
    lockCreditor(): Promise<void> {
        return Promise.resolve();
    }

    findActiveByCreditor(creditorUserId: string): Promise<PersonalDebt[]> {
        const owner = creditorUserId.toLowerCase();
        return Promise.resolve(this.store.values().filter((debt) => debt.creditorUserId === owner && debt.isActive));
    }

    hasOpenForContact(contactId: string): Promise<boolean> {
        return Promise.resolve(this.store.values().some((debt) => debt.contactId === contactId && debt.isActive));
    }

    hasAnyForContact(contactId: string): Promise<boolean> {
        return Promise.resolve(this.store.values().some((debt) => debt.contactId === contactId));
    }

    existsAsCreditor(userId: string): Promise<boolean> {
        const owner = userId.toLowerCase();
        return Promise.resolve(this.store.values().some((debt) => debt.creditorUserId === owner));
    }

    findByIdempotencyKey(creditorUserId: string, key: string): Promise<PersonalDebt | null> {
        const owner = creditorUserId.toLowerCase();
        return Promise.resolve(
            this.store.values().find((debt) => debt.creditorUserId === owner && debt.idempotencyKey === key) ?? null,
        );
    }

    save(debt: PersonalDebt): Promise<void> {
        return attempt(() => {
            this.assertUnique(debt);
            this.store.set(debt.id, debt);
        });
    }

    findIdsByCreditor(creditorUserId: string): Promise<string[]> {
        const owner = creditorUserId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter((debt) => debt.creditorUserId === owner)
                .map((debt) => debt.id),
        );
    }

    async deleteByCreditor(creditorUserId: string): Promise<void> {
        for (const id of await this.findIdsByCreditor(creditorUserId)) this.store.remove(id);
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private sum(predicate: (debt: PersonalDebt) => boolean): number {
        return this.store
            .values()
            .filter(predicate)
            .reduce((total, debt) => total + debt.amountInCents, 0);
    }

    private assertUnique(debt: PersonalDebt): void {
        for (const other of this.store.values()) {
            if (other.id === debt.id) continue;
            const sameKey =
                debt.idempotencyKey !== null &&
                other.creditorUserId === debt.creditorUserId &&
                other.idempotencyKey === debt.idempotencyKey;
            const samePurchaseContact =
                debt.purchaseId !== null &&
                other.purchaseId === debt.purchaseId &&
                other.contactId === debt.contactId &&
                debt.status !== PersonalDebtStatus.CANCELLED &&
                other.status !== PersonalDebtStatus.CANCELLED;
            const sameLoanMovement =
                debt.origin === PersonalDebtOrigin.CASH_LOAN &&
                other.origin === PersonalDebtOrigin.CASH_LOAN &&
                other.movementId === debt.movementId;
            if (sameKey || samePurchaseContact || sameLoanMovement) {
                throw new UniqueConstraintViolationError("unique constraint violated");
            }
        }
    }
}
