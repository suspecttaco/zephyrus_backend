import { randomUUID } from "node:crypto";
import { ExpenseCategory } from "../../../domain/entities/expense-category.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class CreateCategory {
    constructor(
        private readonly categories: IExpenseCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { context: AuthenticatedContext; name: string }): Promise<ExpenseCategory> {
        assertPermission(input.context.role, Permission.RESOURCE_MANAGE);
        return this.unitOfWork.run(async () => {
            const category = ExpenseCategory.create({ id: randomUUID(), name: input.name });
            if (await this.categories.findByName(category.name)) {
                throw new BusinessConflictError("a category with that name already exists");
            }
            await this.categories.save(category);
            return category;
        });
    }
}
