import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import type { Expense } from "../../../domain/entities/expense.js";
import { ForbiddenError, UnprocessableEntityError } from "../../../domain/errors.js";
import { Permission, can } from "../../../domain/permissions.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import { isUuid } from "../../../domain/identifiers.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference, requireMembers } from "../../guards/group-references.js";
import { resolveShoppingListId } from "./expense-shopping-list.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { expenseSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CreateExpense } from "../create-expense.js";

export interface ExpenseWithParticipations {
    expense: Expense;
    participations: ExpenseParticipation[];
}

export interface SplitEntry {
    userId: string;
    amountInCents: number;
}

export interface CreateExpenseForGroupInput {
    context: AuthenticatedContext;
    groupId: string;
    categoryId: string;
    shoppingListId?: string | null;
    description: string;
    notes?: string | null;
    amountInCents: number;
    date?: Date;
    paidBy?: string;
    // Una función se evalúa tras autorizar, para que un reparto inválido de quien no pertenece al hogar sea 403 y no 422.
    split: SplitEntry[] | (() => SplitEntry[]);
}

export class CreateExpenseForGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly categories: IExpenseCategoryRepository,
        private readonly createExpense: CreateExpense,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly shoppingLists?: Pick<IShoppingListRepository, "findById">,
    ) {}

    execute(input: CreateExpenseForGroupInput): Promise<ExpenseWithParticipations> {
        return this.unitOfWork.run(async () => {
            const { group, role } = await asReference(
                authorizeInGroupLocked({
                    context: input.context,
                    groupId: input.groupId,
                    permission: Permission.RESOURCE_WRITE_OWN,
                    groups: this.groups,
                    memberships: this.memberships,
                }),
            );
            if (input.paidBy !== undefined && !can(role, Permission.RESOURCE_MANAGE)) {
                throw new ForbiddenError("forbidden");
            }
            const paidBy = input.paidBy ?? input.context.ownerUserId;
            const split = typeof input.split === "function" ? input.split() : input.split;

            const categoryId = input.categoryId.toLowerCase();
            if (!isUuid(categoryId) || !(await this.categories.findById(categoryId))) {
                throw new UnprocessableEntityError("the category does not exist");
            }
            const shoppingListId = await resolveShoppingListId(this.shoppingLists, group.id, input.shoppingListId);
            await requireMembers(this.memberships, group.id, [paidBy, ...split.map((entry) => entry.userId)]);

            const created = await this.createExpense.execute({
                groupId: group.id,
                paidBy,
                categoryId,
                shoppingListId,
                description: input.description,
                notes: input.notes,
                amountInCents: input.amountInCents,
                date: input.date,
                split,
            });
            await this.domainEvents.record({
                type: DomainEventType.EXPENSE_CREATED,
                aggregateId: created.expense.id,
                groupId: group.id,
                context: input.context,
                payload: {
                    amountInCents: created.expense.amount.amountInCents,
                    paidBy,
                    participantCount: created.participations.length,
                },
                after: expenseSnapshot(created.expense),
            });
            return created;
        });
    }
}
