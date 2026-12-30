import { randomUUID } from "node:crypto";
import { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import type { Expense } from "../../../domain/entities/expense.js";
import { BusinessConflictError, ExpenseRejectedError, ExpenseSplitMismatchError } from "../../../domain/errors.js";
import { expenseDebtCapacity } from "../../../domain/expense-debt-capacity.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { Money } from "../../../domain/value-objects/money.js";
import type { CategoryResolver } from "../../category-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { expenseSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeExpense, expensePermissionFor, lockExpenseGroup } from "./expense-access.js";
import { requireExpenseMembers } from "./expense-members.js";
import { resolveShoppingListId } from "./expense-shopping-list.js";
import type { ExpenseAccessRepositories } from "./expense-access.js";
import type { ExpenseWithParticipations } from "./create-expense-for-group.js";

export interface UpdateExpenseInput {
    context: AuthenticatedContext;
    expenseId: string;
    changes: {
        categoryId?: string;
        shoppingListId?: string | null;
        description?: string;
        notes?: string | null;
        amountInCents?: number;
        date?: Date;
        split?: { userId: string; amountInCents: number }[];
    };
}

export class UpdateExpense {
    constructor(
        private readonly access: ExpenseAccessRepositories,
        private readonly categories: CategoryResolver,
        private readonly participations: IExpenseParticipationRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: UpdateExpenseInput): Promise<ExpenseWithParticipations> {
        return this.unitOfWork.run(async () => {
            await lockExpenseGroup(this.access, this.ledger, input.context, input.expenseId);
            const { resource: current } = await authorizeExpense(
                this.access,
                input.context,
                input.expenseId,
                expensePermissionFor(input.context),
            );
            const { split, categoryId, shoppingListId, ...fields } = input.changes;

            const normalizedCategory = categoryId?.toLowerCase();
            // Repetir la categoría actual no la vuelve a validar: puede estar archivada.
            const assigned =
                normalizedCategory === undefined || normalizedCategory === current.categoryId
                    ? undefined
                    : await this.categories.assertAssignable({ groupId: current.groupId }, normalizedCategory);
            const normalizedList = await resolveShoppingListId(
                this.access.shoppingLists,
                current.groupId,
                shoppingListId,
            );
            const updated = current.with({
                ...fields,
                categoryId: assigned === undefined ? undefined : normalizedCategory,
                customCategory: assigned?.custom,
                shoppingListId: normalizedList,
            });

            const existing = await this.participations.findByExpense(current.id);
            await this.assertDebtCapacity(
                updated,
                split ?? existing.map((share) => ({ userId: share.userId, amountInCents: share.amount.amountInCents })),
            );
            if (split === undefined) {
                if (updated.amount.amountInCents !== current.amount.amountInCents && existing.length > 0) {
                    throw new ExpenseRejectedError(
                        "split_required",
                        "split",
                        "changing the amount requires a new split",
                    );
                }
            } else {
                await requireExpenseMembers(this.access.memberships, current.groupId, {
                    split,
                    splitField: "split",
                    keep: new Set(existing.map((share) => share.userId)),
                });
                const total = split.reduce((sum, entry) => sum.add(Money.fromCents(entry.amountInCents)), Money.zero());
                if (!total.equals(updated.amount)) {
                    throw new ExpenseSplitMismatchError("split total does not match the expense amount");
                }
                await this.participations.softDeleteByExpense(current.id, new Date());
                const next = split.map((entry) =>
                    ExpenseParticipation.create({
                        id: randomUUID(),
                        expenseId: current.id,
                        userId: entry.userId,
                        amountInCents: entry.amountInCents,
                    }),
                );
                for (const participation of next) await this.participations.save(participation);
                await this.ledger.replace(current, existing, next);
            }
            await this.access.expenses.save(updated);
            const before = expenseSnapshot(current);
            const after = expenseSnapshot(updated);
            const changed = Object.keys(before).filter((key) => key !== "updatedAt" && before[key] !== after[key]);
            if (split !== undefined) changed.push("split");
            await this.domainEvents.record({
                type: DomainEventType.EXPENSE_UPDATED,
                aggregateId: current.id,
                groupId: current.groupId,
                context: input.context,
                payload: { changed },
                before,
                after,
            });
            return { expense: updated, participations: await this.participations.findByExpense(current.id) };
        });
    }

    // Las deudas del hogar reservan parte del gasto: un monto o un reparto nuevos no pueden dejarlas sin respaldo.
    private async assertDebtCapacity(
        expense: Expense,
        shares: readonly { userId: string; amountInCents: number }[],
    ): Promise<void> {
        const reserved = (await this.access.debts?.sumOpenByExpense(expense.id)) ?? 0;
        if (reserved === 0) return;
        const capacity = expenseDebtCapacity({
            amountInCents: expense.amount.amountInCents,
            paidBy: expense.paidBy,
            participations: shares,
            openDebtsInCents: reserved,
        });
        if (capacity < 0) throw new BusinessConflictError("the change would leave household debts without backing");
    }
}
