import type { Expense } from "../../../domain/entities/expense.js";
import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { UserRole } from "../../../domain/enums.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import { groupRoleToUserRole } from "../../../domain/user-roles.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { canSee, isManager } from "./household-debt-access.js";

export type ExpenseDebtsByExpense = ReadonlyMap<string, readonly HouseholdDebt[]>;

// Las deudas de un gasto solo se muestran a quien las ve (acreedor, deudor y gestores); para el resto del hogar el gasto
// no lleva marca alguna.
export class ExpenseDebtViews {
    constructor(
        private readonly memberships: Pick<IGroupMembershipRepository, "find">,
        private readonly debts: Pick<IHouseholdDebtRepository, "findByExpenseIds">,
    ) {}

    async forExpenses(context: AuthenticatedContext, expenses: readonly Expense[]): Promise<ExpenseDebtsByExpense> {
        const result = new Map<string, HouseholdDebt[]>();
        if (expenses.length === 0) return result;
        const managerOf = new Map<string, boolean>();
        for (const groupId of new Set(expenses.map((expense) => expense.groupId))) {
            managerOf.set(groupId, await this.isManagerIn(context, groupId));
        }
        const groupOfExpense = new Map(expenses.map((expense) => [expense.id, expense.groupId]));
        for (const debt of await this.debts.findByExpenseIds(expenses.map((expense) => expense.id))) {
            const manager = managerOf.get(groupOfExpense.get(debt.expenseId) ?? "") ?? false;
            if (!canSee(debt, context.ownerUserId, manager)) continue;
            result.set(debt.expenseId, [...(result.get(debt.expenseId) ?? []), debt]);
        }
        return result;
    }

    private async isManagerIn(context: AuthenticatedContext, groupId: string): Promise<boolean> {
        if (context.role === UserRole.HOUSEHOLD_ADMIN) return true;
        const membership = await this.memberships.find(groupId, context.ownerUserId);
        return membership !== null && isManager(groupRoleToUserRole(membership.role));
    }
}
