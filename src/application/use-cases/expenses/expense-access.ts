import { UserRole } from "../../../domain/enums.js";
import type { Expense } from "../../../domain/entities/expense.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import type { Permission } from "../../../domain/permissions.js";
import { authorizeResource, permissionForOwnership } from "../../guards/authorize-in-group.js";
import type { GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface ExpenseAccessRepositories extends GroupAccessRepositories {
    expenses: IExpenseRepository;
    // Opcional para los dobles que no conocen las deudas del hogar; el cableado real siempre lo informa.
    debts?: Pick<IHouseholdDebtRepository, "sumOpenByExpense">;
    shoppingLists?: Pick<IShoppingListRepository, "findById">;
}

export function authorizeExpense(
    repositories: ExpenseAccessRepositories,
    context: AuthenticatedContext,
    expenseId: string,
    permission: (expense: Expense) => Permission,
) {
    return authorizeResource({
        context,
        resourceId: expenseId,
        find: (id) => repositories.expenses.findById(id, { includeDeleted: true }),
        permission,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

// Lee el gasto solo para conocer su grupo; quien llama vuelve a leerlo (autorización incluida) ya bajo el bloqueo.
// Quien no pertenece al hogar no bloquea: la autorización posterior le responde 403 sin haber esperado a nadie.
export async function lockExpenseGroup(
    repositories: ExpenseAccessRepositories,
    ledger: CrossBalanceLedger,
    context: AuthenticatedContext,
    expenseId: string,
): Promise<void> {
    const expense = await repositories.expenses.findById(expenseId, { includeDeleted: true });
    if (!expense) return;
    const isMember = (await repositories.memberships.find(expense.groupId, context.ownerUserId)) !== null;
    if (isMember || context.role === UserRole.HOUSEHOLD_ADMIN) await ledger.lock(expense.groupId);
}

export function expensePermissionFor(context: AuthenticatedContext): (expense: Expense) => Permission {
    return (expense) => permissionForOwnership(expense.paidBy === context.ownerUserId);
}
