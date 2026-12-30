import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    DueChargeQuery,
    IInstallmentPurchaseRepository,
    InstallmentPurchaseCount,
    InstallmentPurchaseSearchQuery,
    InstallmentPurchaseSortField,
} from "../../domain/repositories/installment-purchase-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

type ComparableSortField = Exclude<InstallmentPurchaseSortField, "nextChargeDate">;

const SORT_KEYS: Readonly<Record<ComparableSortField, (purchase: InstallmentPurchase) => string | number>> = {
    id: (purchase) => purchase.id,
    createdAt: (purchase) => purchase.createdAt.getTime(),
    startDate: (purchase) => purchase.startDate.getTime(),
    totalAmountInCents: (purchase) => purchase.totalAmount.amountInCents,
    monthlyPaymentInCents: (purchase) => purchase.monthlyPayment.amountInCents,
};

function civilKey(purchase: InstallmentPurchase): number | null {
    const date = purchase.nextChargeDate;
    return date === null ? null : date.year * 10_000 + date.month * 100 + date.day;
}

// Réplica del ORDER BY de Postgres: vigentes primero, fecha ascendente con nulos al final, alta y posición de inserción.
// En desc es el inverso exacto (vigentes al final, nulos primero), igual que NULLS FIRST.
function byNextCharge(items: readonly InstallmentPurchase[], order: "asc" | "desc"): InstallmentPurchase[] {
    const sign = order === "asc" ? 1 : -1;
    return items
        .map((purchase, position) => ({ purchase, position }))
        .sort((a, b) => {
            const left = civilKey(a.purchase);
            const right = civilKey(b.purchase);
            const byDate = left === right ? 0 : left === null ? 1 : right === null ? -1 : left - right;
            const byActive = Number(b.purchase.isActive) - Number(a.purchase.isActive);
            return (
                sign *
                (byActive ||
                    byDate ||
                    a.purchase.createdAt.getTime() - b.purchase.createdAt.getTime() ||
                    a.position - b.position)
            );
        })
        .map(({ purchase }) => purchase);
}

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

    countByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchaseCount[]> {
        const wanted = new Set(accountIds);
        const counts = new Map<string, InstallmentPurchaseCount>();
        for (const purchase of this.store.values()) {
            if (!wanted.has(purchase.accountId)) continue;
            const key = `${purchase.accountId}:${String(purchase.isActive)}`;
            const current = counts.get(key);
            if (current) current.count += 1;
            else counts.set(key, { accountId: purchase.accountId, active: purchase.isActive, count: 1 });
        }
        return Promise.resolve([...counts.values()]);
    }

    countActiveByCategory(accountIds: readonly string[], category: string): Promise<number> {
        const wanted = new Set(accountIds);
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (purchase) => purchase.isActive && purchase.category === category && wanted.has(purchase.accountId),
                ).length,
        );
    }

    existsWithCategory(categoryId: string): Promise<boolean> {
        return Promise.resolve(this.store.values().some((purchase) => purchase.category === categoryId));
    }

    search(query: InstallmentPurchaseSearchQuery): Promise<Page<InstallmentPurchase>> {
        const wanted = new Set(query.accountIds);
        const matching = this.store
            .values()
            .filter(
                (purchase) =>
                    wanted.has(purchase.accountId) &&
                    (query.active === undefined || purchase.isActive === query.active),
            );
        const sortBy = query.sortBy ?? "createdAt";
        const order = query.order ?? "desc";
        const sorted =
            sortBy === "nextChargeDate" ? byNextCharge(matching, order) : sortedBy(matching, SORT_KEYS[sortBy], order);
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map((purchase) => purchase.clone()), total: page.total });
    }

    save(purchase: InstallmentPurchase): Promise<void> {
        this.store.set(purchase.id, purchase);
        return Promise.resolve();
    }

    deleteByAccounts(accountIds: readonly string[]): Promise<void> {
        const wanted = new Set(accountIds);
        for (const purchase of this.store.values()) {
            if (wanted.has(purchase.accountId)) this.store.remove(purchase.id);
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
