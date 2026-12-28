import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import type { Expense } from "../../../domain/entities/expense.js";
import {
    ExpenseRejectedError,
    ForbiddenError,
    IdempotencyConflictError,
    NotFoundError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { Permission, canInGroup } from "../../../domain/permissions.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type {
    ExpenseRequest,
    IExpenseRequestRepository,
} from "../../../domain/repositories/expense-request-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import { isUuid } from "../../../domain/identifiers.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { requireExpenseMembers } from "./expense-members.js";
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
    // Nombre del campo del cuerpo que trae el reparto, para señalarlo en los errores.
    splitField?: "split" | "participants";
    idempotency?: { key: string; fingerprint: string };
}

export interface CreatedExpenseForGroup extends ExpenseWithParticipations {
    replayed: boolean;
}

export interface ExpenseIdempotency {
    requests: IExpenseRequestRepository;
    expenses: Pick<IExpenseRepository, "findById">;
    participations: Pick<IExpenseParticipationRepository, "findByExpense">;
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
        private readonly idempotencyStore?: ExpenseIdempotency,
    ) {}

    async execute(input: CreateExpenseForGroupInput): Promise<CreatedExpenseForGroup> {
        try {
            return await this.unitOfWork.run(() => this.create(input));
        } catch (error) {
            // Otra petición ganó la clave desde otro hogar, donde el bloqueo no las serializa.
            if (
                error instanceof UniqueConstraintViolationError &&
                input.idempotency !== undefined &&
                (await this.store().requests.find(input.context.ownerUserId, input.idempotency.key))
            ) {
                return this.unitOfWork.run(() => this.create(input));
            }
            throw error;
        }
    }

    private async create(input: CreateExpenseForGroupInput): Promise<CreatedExpenseForGroup> {
        const { group, role } = await this.authorize(input);
        if (input.paidBy !== undefined && !canInGroup(role, Permission.RESOURCE_MANAGE)) {
            throw new ForbiddenError("forbidden");
        }
        const { idempotency } = input;
        if (idempotency !== undefined) {
            const existing = await this.store().requests.find(input.context.ownerUserId, idempotency.key);
            if (existing) return this.replay(existing, idempotency.fingerprint);
        }
        const paidBy = input.paidBy ?? input.context.ownerUserId;
        const split = typeof input.split === "function" ? input.split() : input.split;

        const categoryId = input.categoryId.toLowerCase();
        if (!isUuid(categoryId) || !(await this.categories.findById(categoryId))) {
            throw new ExpenseRejectedError("unknown_category", "categoryId", "the category does not exist");
        }
        const shoppingListId = await resolveShoppingListId(this.shoppingLists, group.id, input.shoppingListId);
        await requireExpenseMembers(this.memberships, group.id, {
            paidBy,
            split,
            splitField: input.splitField ?? "split",
        });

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
        if (idempotency !== undefined) {
            await this.store().requests.save({
                userId: input.context.ownerUserId,
                key: idempotency.key,
                fingerprint: idempotency.fingerprint,
                expenseId: created.expense.id,
                createdAt: created.expense.createdAt,
            });
        }
        return { ...created, replayed: false };
    }

    private async authorize(input: CreateExpenseForGroupInput) {
        try {
            return await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_WRITE_OWN,
                groups: this.groups,
                memberships: this.memberships,
            });
        } catch (error) {
            if (error instanceof NotFoundError) {
                throw new ExpenseRejectedError("group_deleted", "groupId", "referenced entity does not exist");
            }
            throw error;
        }
    }

    private async replay(existing: ExpenseRequest, fingerprint: string): Promise<CreatedExpenseForGroup> {
        if (existing.fingerprint !== fingerprint) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        const { expenses, participations } = this.store();
        const expense = await expenses.findById(existing.expenseId);
        if (!expense) throw new IdempotencyConflictError("the expense of this idempotency key was deleted");
        return { expense, participations: await participations.findByExpense(expense.id), replayed: true };
    }

    private store(): ExpenseIdempotency {
        if (!this.idempotencyStore) throw new Error("expense idempotency is not configured");
        return this.idempotencyStore;
    }
}
