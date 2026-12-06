import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class DeleteCategory {
    constructor(
        private readonly categories: IExpenseCategoryRepository,
        private readonly expenses: IExpenseRepository,
        private readonly budgets: Pick<IBudgetRepository, "existsForCategory">,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { context: AuthenticatedContext; categoryId: string }): Promise<void> {
        assertPermission(input.context.role, Permission.RESOURCE_MANAGE);
        return this.unitOfWork.run(async () => {
            const id = input.categoryId.toLowerCase();
            const category = isUuid(id) ? await this.categories.findById(id) : null;
            if (!category) throw new NotFoundError("category not found");

            // Los gastos eliminados también cuentan: siguen referenciando la categoría (FK RESTRICT en PostgreSQL).
            const used = await this.expenses.search({
                categoryId: category.id,
                includeDeleted: true,
                page: 1,
                limit: 1,
            });
            if (used.total > 0) throw new BusinessConflictError("the category is used by expenses");
            if (await this.budgets.existsForCategory(category.id)) {
                throw new BusinessConflictError("the category is used by budgets");
            }
            await this.categories.delete(category.id);
        });
    }
}
