import type { ExpenseCategory } from "../../../domain/entities/expense-category.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type {
    CategoryListQuery,
    IExpenseCategoryRepository,
} from "../../../domain/repositories/expense-category-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListCategories {
    constructor(private readonly categories: IExpenseCategoryRepository) {}

    execute(input: { context: AuthenticatedContext; query: CategoryListQuery }): Promise<Page<ExpenseCategory>> {
        assertPermission(input.context.role, Permission.RESOURCE_READ);
        return this.categories.list(input.query);
    }
}
