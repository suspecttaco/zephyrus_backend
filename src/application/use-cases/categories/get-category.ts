import type { ExpenseCategory } from "../../../domain/entities/expense-category.js";
import { NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class GetCategory {
    constructor(private readonly categories: IExpenseCategoryRepository) {}

    async execute(input: { context: AuthenticatedContext; categoryId: string }): Promise<ExpenseCategory> {
        assertPermission(input.context.role, Permission.RESOURCE_READ);
        const id = input.categoryId.toLowerCase();
        const category = isUuid(id) ? await this.categories.findById(id) : null;
        if (!category) throw new NotFoundError("category not found");
        return category;
    }
}
