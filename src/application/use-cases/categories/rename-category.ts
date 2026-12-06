import type { ExpenseCategory } from "../../../domain/entities/expense-category.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class RenameCategory {
    constructor(
        private readonly categories: IExpenseCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { context: AuthenticatedContext; categoryId: string; name: string }): Promise<ExpenseCategory> {
        assertPermission(input.context.role, Permission.RESOURCE_MANAGE);
        return this.unitOfWork.run(async () => {
            const id = input.categoryId.toLowerCase();
            const category = isUuid(id) ? await this.categories.findById(id) : null;
            if (!category) throw new NotFoundError("category not found");

            category.rename(input.name);
            const sameName = await this.categories.findByName(category.name);
            if (sameName && sameName.id !== category.id) {
                throw new BusinessConflictError("a category with that name already exists");
            }
            await this.categories.save(category);
            return category;
        });
    }
}
