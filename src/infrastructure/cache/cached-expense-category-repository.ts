import type { ExpenseCategory } from "../../domain/entities/expense-category.js";
import type {
    CategoryListQuery,
    IExpenseCategoryRepository,
} from "../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type { CacheInvalidator } from "./cache-invalidator.js";
import type { CachedReader } from "./cached-reader.js";
import { categoryPageCodec } from "./entity-codecs.js";
import { CATALOG_SCOPE } from "./scopes.js";

export class CachedExpenseCategoryRepository implements IExpenseCategoryRepository {
    constructor(
        private readonly inner: IExpenseCategoryRepository,
        private readonly reader: CachedReader,
        private readonly invalidator: CacheInvalidator,
        private readonly ttlMs: number,
    ) {}

    findById(id: string): Promise<ExpenseCategory | null> {
        return this.inner.findById(id);
    }

    findByIds(ids: readonly string[]): Promise<ExpenseCategory[]> {
        return this.inner.findByIds(ids);
    }

    findByName(name: string): Promise<ExpenseCategory | null> {
        return this.inner.findByName(name);
    }

    listAll(): Promise<ExpenseCategory[]> {
        return this.inner.listAll();
    }

    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>> {
        return this.reader.read({
            entity: "category",
            scope: CATALOG_SCOPE,
            query,
            ttlMs: this.ttlMs,
            codec: categoryPageCodec,
            load: () => this.inner.list(query),
        });
    }

    async save(category: ExpenseCategory): Promise<void> {
        await this.inner.save(category);
        await this.invalidator.invalidate(CATALOG_SCOPE);
    }

    async delete(id: string): Promise<void> {
        await this.inner.delete(id);
        await this.invalidator.invalidate(CATALOG_SCOPE);
    }
}
