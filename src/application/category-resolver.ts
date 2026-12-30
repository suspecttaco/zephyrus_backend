import {
    householdBaseCategories,
    PERSONAL_BASE_CATEGORIES,
    resolveCategoryList,
    type BaseCategory,
    type CategoryItem,
    type CategoryScope,
} from "../domain/category-list.js";
import { ExpenseRejectedError } from "../domain/errors.js";
import type { IExpenseCategoryRepository } from "../domain/repositories/expense-category-repository.js";
import type { IOwnCategoryRepository } from "../domain/repositories/own-category-repository.js";

export class CategoryResolver {
    constructor(
        private readonly own: Pick<IOwnCategoryRepository, "listByScope">,
        private readonly catalog: Pick<IExpenseCategoryRepository, "listAll" | "findByIds">,
    ) {}

    async bases(scope: CategoryScope): Promise<readonly BaseCategory[]> {
        if ("userId" in scope) return PERSONAL_BASE_CATEGORIES;
        return householdBaseCategories(await this.catalog.listAll());
    }

    async list(scope: CategoryScope): Promise<CategoryItem[]> {
        return resolveCategoryList(await this.bases(scope), await this.own.listByScope(scope));
    }

    // Los ids desconocidos se omiten; las archivadas conservan su nombre.
    async namesFor(scope: CategoryScope, ids: Iterable<string>): Promise<Map<string, string>> {
        const items = await this.itemsFor(scope, [...new Set(ids)]);
        return new Map(items.map((item) => [item.id, item.name]));
    }

    async assertAssignable(scope: CategoryScope, categoryId: string): Promise<{ custom: boolean }> {
        const item = (await this.itemsFor(scope, [categoryId])).at(0);
        // El campo es el que envía el cliente: `category` en lo personal y `categoryId` en el hogar.
        const field = "userId" in scope ? "category" : "categoryId";
        if (!item) {
            throw new ExpenseRejectedError("unknown_category", field, "the category does not exist");
        }
        if (item.archived) {
            throw new ExpenseRejectedError("category_archived", field, "the category is archived");
        }
        return { custom: !item.base };
    }

    private async itemsFor(scope: CategoryScope, ids: readonly string[]): Promise<CategoryItem[]> {
        if (ids.length === 0) return [];
        const rows = await this.own.listByScope(scope);
        const bases =
            "userId" in scope ? PERSONAL_BASE_CATEGORIES : householdBaseCategories(await this.catalog.findByIds(ids));
        return resolveCategoryList(bases, rows).filter((item) => ids.includes(item.id));
    }
}

// Para quien se construye sin repositorios de categorías: admite las predeterminadas y ninguna propia.
export const predefinedCategoriesOnly = new CategoryResolver(
    { listByScope: () => Promise.resolve([]) },
    { listAll: () => Promise.resolve([]), findByIds: () => Promise.resolve([]) },
);
