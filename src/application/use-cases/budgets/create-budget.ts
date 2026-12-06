import { randomUUID } from "node:crypto";
import { Budget } from "../../../domain/entities/budget.js";
import { BusinessConflictError, UnprocessableEntityError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission } from "../../../domain/permissions.js";
import type { IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export const MAX_BUDGET_PERIOD_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateBudgetInput {
    context: AuthenticatedContext;
    groupId: string;
    categoryId: string;
    limitAmountInCents: number;
    periodStart: Date;
    periodEnd: Date;
}

export class CreateBudget {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly categories: IExpenseCategoryRepository,
        private readonly budgets: IBudgetRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: CreateBudgetInput): Promise<Budget> {
        return this.unitOfWork.run(async () => {
            const { group } = await authorizeInGroup({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups: this.groups,
                memberships: this.memberships,
            });

            const categoryId = input.categoryId.toLowerCase();
            if (!isUuid(categoryId) || !(await this.categories.findById(categoryId))) {
                throw new UnprocessableEntityError("the category does not exist");
            }

            const durationMs = input.periodEnd.getTime() - input.periodStart.getTime();
            if (durationMs <= 0) throw new UnprocessableEntityError("periodEnd must be after periodStart");
            if (durationMs > MAX_BUDGET_PERIOD_DAYS * DAY_MS) {
                throw new UnprocessableEntityError(`the period cannot exceed ${String(MAX_BUDGET_PERIOD_DAYS)} days`);
            }

            // La comprobación y el alta comparten bloqueo: sin él, dos altas concurrentes verían ambas el periodo libre.
            await this.budgets.lockForCreation(group.id, categoryId);
            const overlapping = await this.budgets.findOverlapping(
                group.id,
                categoryId,
                input.periodStart,
                input.periodEnd,
            );
            if (overlapping.length > 0) throw new BusinessConflictError("a budget already covers that period");

            const budget = Budget.create({
                id: randomUUID(),
                groupId: group.id,
                categoryId,
                limitAmountInCents: input.limitAmountInCents,
                periodStart: input.periodStart,
                periodEnd: input.periodEnd,
                createdBy: input.context.ownerUserId,
            });
            await this.budgets.save(budget);
            return budget;
        });
    }
}
