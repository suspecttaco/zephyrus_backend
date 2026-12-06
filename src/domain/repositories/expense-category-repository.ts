import type { ExpenseCategory } from "../entities/expense-category.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type CategorySortField = "id" | "name" | "createdAt";

export interface CategoryListQuery extends PageQuery, SortQuery<CategorySortField> {
    q?: string;
}

export interface IExpenseCategoryRepository {
    findById(id: string): Promise<ExpenseCategory | null>;
    findByName(name: string): Promise<ExpenseCategory | null>;
    list(query: CategoryListQuery): Promise<Page<ExpenseCategory>>;
    save(category: ExpenseCategory): Promise<void>;
    delete(id: string): Promise<void>;
}
