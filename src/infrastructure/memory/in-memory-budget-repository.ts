import type { Budget } from "../../domain/entities/budget.js";
import type {
    BudgetSearchQuery,
    BudgetSortField,
    IBudgetRepository,
} from "../../domain/repositories/budget-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<BudgetSortField, (budget: Budget) => string | number>> = {
    id: (budget) => budget.id,
    periodStart: (budget) => budget.periodStart.getTime(),
    limitAmountInCents: (budget) => budget.limitAmount.amountInCents,
    createdAt: (budget) => budget.createdAt.getTime(),
};

// Periodos semiabiertos [start, end): comparten un instante solo si cada uno empieza antes de que termine el otro.
function overlaps(budget: Budget, from: Date | undefined, to: Date | undefined): boolean {
    if (to !== undefined && budget.periodStart >= to) return false;
    if (from !== undefined && budget.periodEnd <= from) return false;
    return true;
}

export class InMemoryBudgetRepository implements IBudgetRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Budget>();

    findById(id: string): Promise<Budget | null> {
        return Promise.resolve(this.store.get(id) ?? null);
    }

    search(query: BudgetSearchQuery): Promise<Page<Budget>> {
        const matching = this.store.values().filter((budget) => {
            if (budget.groupId !== query.groupId) return false;
            if (query.categoryId !== undefined && budget.categoryId !== query.categoryId) return false;
            return overlaps(budget, query.from, query.to);
        });
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "periodStart"], query.order ?? "desc");
        return Promise.resolve(paginate(sorted, query));
    }

    findOverlapping(groupId: string, categoryId: string, from: Date, to: Date): Promise<Budget[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (budget) =>
                        budget.groupId === groupId && budget.categoryId === categoryId && overlaps(budget, from, to),
                ),
        );
    }

    existsWithCategory(categoryId: string): Promise<boolean> {
        return Promise.resolve(this.store.values().some((budget) => budget.categoryId === categoryId));
    }

    lockForCreation(): Promise<void> {
        return Promise.resolve();
    }

    save(budget: Budget): Promise<void> {
        this.store.set(budget.id, budget);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
