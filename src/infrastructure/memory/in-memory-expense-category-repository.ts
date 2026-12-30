import { ExpenseCategory } from "../../domain/entities/expense-category.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    CategoryListQuery,
    CategorySortField,
    IExpenseCategoryRepository,
} from "../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { accentInsensitiveMatcher } from "../../domain/search-text.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<CategorySortField, (category: ExpenseCategory) => string | number>> = {
    id: (category) => category.id,
    name: (category) => category.name,
    createdAt: (category) => category.createdAt.getTime(),
};

function copy(category: ExpenseCategory): ExpenseCategory {
    return ExpenseCategory.restore({
        id: category.id,
        name: category.name,
        createdAt: category.createdAt,
        updatedAt: category.updatedAt,
    });
}

export class InMemoryExpenseCategoryRepository implements IExpenseCategoryRepository, SnapshotCapable {
    private readonly store = new MemoryStore<ExpenseCategory>();

    constructor(initial: readonly ExpenseCategory[] = []) {
        for (const category of initial) this.store.set(category.id, copy(category));
    }

    findById(id: string): Promise<ExpenseCategory | null> {
        const category = this.store.get(id);
        return Promise.resolve(category ? copy(category) : null);
    }

    findByIds(ids: readonly string[]): Promise<ExpenseCategory[]> {
        const found = [...new Set(ids)].flatMap((id) => {
            const category = this.store.get(id);
            return category ? [copy(category)] : [];
        });
        return Promise.resolve(found);
    }

    findByName(name: string): Promise<ExpenseCategory | null> {
        const wanted = name.toLowerCase();
        const category = this.store.values().find((stored) => stored.name.toLowerCase() === wanted);
        return Promise.resolve(category ? copy(category) : null);
    }

    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>> {
        const matches = query.q === undefined ? undefined : accentInsensitiveMatcher(query.q);
        const matching = this.store.values().filter((category) => matches === undefined || matches(category.name));
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "asc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map(copy), total: page.total });
    }

    listAll(): Promise<ExpenseCategory[]> {
        return Promise.resolve(sortedBy(this.store.values(), SORT_KEYS.createdAt, "asc").map(copy));
    }

    save(category: ExpenseCategory): Promise<void> {
        const lowered = category.name.toLowerCase();
        const duplicate = this.store
            .values()
            .some((stored) => stored.id !== category.id && stored.name.toLowerCase() === lowered);
        if (duplicate) {
            return Promise.reject(new UniqueConstraintViolationError("category name already exists"));
        }
        this.store.set(category.id, copy(category));
        return Promise.resolve();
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
