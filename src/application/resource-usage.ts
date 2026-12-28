import { InvestmentStatus, LoanStatus, ShoppingListStatus } from "../domain/enums.js";
import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IBudgetRepository } from "../domain/repositories/budget-repository.js";
import type { IGroupMembershipRepository } from "../domain/repositories/group-membership-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { IInvestmentRepository } from "../domain/repositories/investment-repository.js";
import type { ILoanRepository } from "../domain/repositories/loan-repository.js";
import type { IShoppingListRepository } from "../domain/repositories/shopping-list-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";

// Solo interesa el total: se pide la página mínima.
const ONLY_TOTAL = { page: 1, limit: 1 };

export async function countActivePurchases(
    accounts: Pick<IAccountRepository, "findByUser">,
    purchases: Pick<IInstallmentPurchaseRepository, "countByAccounts">,
    userId: string,
): Promise<number> {
    const own = await accounts.findByUser(userId);
    const counts = await purchases.countByAccounts(own.map((account) => account.id));
    return counts.reduce((total, entry) => total + (entry.active ? entry.count : 0), 0);
}

// Las pertenencias de cuentas eliminadas se conservan por el historial, pero no ocupan lugar.
export async function countLivingMembers(
    memberships: Pick<IGroupMembershipRepository, "findByGroup">,
    users: Pick<IUserRepository, "findByIds">,
    groupId: string,
): Promise<number> {
    const members = await memberships.findByGroup(groupId);
    const found = await users.findByIds(members.map((member) => member.userId));
    return found.filter((user) => !user.isDeleted()).length;
}

export async function countCurrentBudgets(
    budgets: Pick<IBudgetRepository, "search">,
    groupId: string,
    now: Date,
): Promise<number> {
    return (await budgets.search({ ...ONLY_TOTAL, groupId, from: now })).total;
}

export async function countOpenShoppingLists(
    lists: Pick<IShoppingListRepository, "search">,
    groupId: string,
): Promise<number> {
    return (await lists.search({ ...ONLY_TOTAL, groupId, status: ShoppingListStatus.OPEN })).total;
}

export async function countShoppingListItems(
    lists: Pick<IShoppingListRepository, "searchItems">,
    listId: string,
): Promise<number> {
    return (await lists.searchItems({ ...ONLY_TOTAL, listId })).total;
}

export async function countUnsettledLoans(loans: Pick<ILoanRepository, "search">, groupId: string): Promise<number> {
    return (await loans.search({ ...ONLY_TOTAL, groupId, status: LoanStatus.ACTIVE })).total;
}

export async function countActiveInvestments(
    investments: Pick<IInvestmentRepository, "search">,
    groupId: string,
): Promise<number> {
    return (await investments.search({ ...ONLY_TOTAL, groupId, status: InvestmentStatus.ACTIVE })).total;
}
