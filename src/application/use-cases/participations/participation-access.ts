import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import type { Expense } from "../../../domain/entities/expense.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import type { Permission } from "../../../domain/permissions.js";
import { expenseDebtCapacity } from "../../../domain/expense-debt-capacity.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import { authorizeResource, permissionForOwnership } from "../../guards/authorize-in-group.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { lockExpenseGroup } from "../expenses/expense-access.js";
import type { ExpenseAccessRepositories } from "../expenses/expense-access.js";

export interface ParticipationAccessRepositories extends ExpenseAccessRepositories {
    participations: IExpenseParticipationRepository;
}

export interface LoadedParticipation {
    groupId: string;
    participation: ExpenseParticipation;
    expense: Expense;
    isDeleted(): boolean;
}

// El pagador del gasto o el propio participante pueden tocar la fila; el resto necesita ser administrador del hogar.
export function isParticipationOwner(context: AuthenticatedContext, expense: Expense, participantId: string): boolean {
    return expense.paidBy === context.ownerUserId || participantId === context.ownerUserId;
}

export function authorizeParticipation(
    repositories: ParticipationAccessRepositories,
    context: AuthenticatedContext,
    participationId: string,
    permission: (loaded: LoadedParticipation) => Permission,
) {
    return authorizeResource<LoadedParticipation>({
        context,
        resourceId: participationId,
        find: async (id) => {
            const participation = await repositories.participations.findById(id, { includeDeleted: true });
            if (!participation) return null;
            const expense = await repositories.expenses.findById(participation.expenseId, { includeDeleted: true });
            if (!expense) return null;
            return {
                groupId: expense.groupId,
                participation,
                expense,
                isDeleted: () => participation.isDeleted() || expense.isDeleted(),
            };
        },
        permission,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

export async function lockParticipationGroup(
    repositories: ParticipationAccessRepositories,
    ledger: CrossBalanceLedger,
    context: AuthenticatedContext,
    participationId: string,
): Promise<void> {
    const participation = await repositories.participations.findById(participationId, { includeDeleted: true });
    if (participation) await lockExpenseGroup(repositories, ledger, context, participation.expenseId);
}

export function participationPermissionFor(context: AuthenticatedContext): (loaded: LoadedParticipation) => Permission {
    return ({ expense, participation }) =>
        permissionForOwnership(isParticipationOwner(context, expense, participation.userId));
}

export async function assertWithinExpenseAmount(
    participations: IExpenseParticipationRepository,
    expense: Expense,
    candidateInCents: number,
    excludingId?: string,
): Promise<void> {
    const assigned = (await participations.findByExpense(expense.id))
        .filter((share) => share.id !== excludingId)
        .reduce((sum, share) => sum + share.amount.amountInCents, 0);
    if (assigned + candidateInCents > expense.amount.amountInCents) {
        throw new BusinessConflictError("the participations would exceed the expense amount");
    }
}

// Las deudas del hogar reservan parte del gasto: una participación ajena al pagador no puede invadir esa reserva.
export async function assertDebtCapacityRespected(
    participations: IExpenseParticipationRepository,
    debts: Pick<IHouseholdDebtRepository, "sumOpenByExpense"> | undefined,
    expense: Expense,
    change: { userId: string; nextInCents: number; excludingId?: string },
): Promise<void> {
    const reserved = (await debts?.sumOpenByExpense(expense.id)) ?? 0;
    if (reserved === 0) return;
    const shares = (await participations.findByExpense(expense.id))
        .filter((share) => share.id !== change.excludingId)
        .map((share) => ({ userId: share.userId, amountInCents: share.amount.amountInCents }));
    shares.push({ userId: change.userId, amountInCents: change.nextInCents });
    const capacity = expenseDebtCapacity({
        amountInCents: expense.amount.amountInCents,
        paidBy: expense.paidBy,
        participations: shares,
        openDebtsInCents: reserved,
    });
    if (capacity < 0) throw new BusinessConflictError("the participations would invade the household debts");
}
