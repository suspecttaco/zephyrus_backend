import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    DueChargeQuery,
    IInstallmentPurchaseRepository,
    InstallmentPurchaseSearchQuery,
    InstallmentPurchaseSortField,
} from "../../domain/repositories/installment-purchase-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<InstallmentPurchaseSortField, (purchase: InstallmentPurchase) => string | number>> = {
    id: (purchase) => purchase.id,
    createdAt: (purchase) => purchase.createdAt.getTime(),
    startDate: (purchase) => purchase.startDate.getTime(),
    totalAmountInCents: (purchase) => purchase.totalAmount.amountInCents,
    monthlyPaymentInCents: (purchase) => purchase.monthlyPayment.amountInCents,
};

export class InMemoryInstallmentPurchaseRepository implements IInstallmentPurchaseRepository, SnapshotCapable {
    private readonly store = new MemoryStore<InstallmentPurchase>();

    findById(id: string): Promise<InstallmentPurchase | null> {
        const purchase = this.store.get(id);
        return Promise.resolve(purchase ? purchase.clone() : null);
    }

    // La exclusión la da MemoryUnitOfWork.
    findByIdForUpdate(id: string): Promise<InstallmentPurchase | null> {
        return this.findById(id);
    }

    findByAccount(accountId: string): Promise<InstallmentPurchase[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((purchase) => purchase.accountId === accountId)
                .map((purchase) => purchase.clone()),
        );
    }

    findActiveByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchase[]> {
        const wanted = new Set(accountIds);
        return Promise.resolve(
            this.store
                .values()
                .filter((purchase) => purchase.isActive && wanted.has(purchase.accountId))
                .sort(
                    (a, b) =>
                        (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0) ||
                        a.createdAt.getTime() - b.createdAt.getTime() ||
                        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
                )
                .map((purchase) => purchase.clone()),
        );
    }

    findDueForCharge(query: DueChargeQuery): Promise<InstallmentPurchase[]> {
        const after = query.afterId === null ? null : query.afterId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (purchase) =>
                        purchase.isActive &&
                        (after === null || purchase.id.toLowerCase() > after) &&
                        (purchase.nextChargeDate === null
                            ? query.includeUnscheduled === true
                            : purchase.isChargeDue(query.today)),
                )
                .sort((a, b) => (a.id.toLowerCase() < b.id.toLowerCase() ? -1 : 1))
                .slice(0, query.limit)
                .map((purchase) => purchase.clone()),
        );
    }

    search(query: InstallmentPurchaseSearchQuery): Promise<Page<InstallmentPurchase>> {
        const matching = this.store
            .values()
            .filter(
                (purchase) =>
                    purchase.accountId === query.accountId &&
                    (query.active === undefined || purchase.isActive === query.active),
            );
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map((purchase) => purchase.clone()), total: page.total });
    }

    save(purchase: InstallmentPurchase): Promise<void> {
        this.store.set(purchase.id, purchase);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
