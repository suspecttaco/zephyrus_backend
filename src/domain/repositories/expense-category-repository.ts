import type { ExpenseCategory } from "../entities/expense-category.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type CategorySortField = "id" | "name" | "createdAt";

export interface CategoryListQuery extends PageQuery, SortQuery<CategorySortField> {
    // Subcadena del nombre, sin distinguir mayúsculas ni acentos (la ñ sí se distingue).
    q?: string;
}

export interface IExpenseCategoryRepository {
    findById(id: string): Promise<ExpenseCategory | null>;
    // Las que no existan se omiten del resultado.
    findByIds(ids: readonly string[]): Promise<ExpenseCategory[]>;
    findByName(name: string): Promise<ExpenseCategory | null>;
    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>>;
    save(category: ExpenseCategory): Promise<void>;
    delete(id: string): Promise<void>;
}
