import { activeCategoryCount } from "../../../domain/category-list.js";
import { Permission } from "../../../domain/permissions.js";
import type { IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { IHouseholdInvitationRepository } from "../../../domain/repositories/household-invitation-repository.js";
import type { IInvestmentRepository } from "../../../domain/repositories/investment-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import {
    countActiveInvestments,
    countCurrentBudgets,
    countLivingMembers,
    countOpenShoppingLists,
    countUnsettledLoans,
} from "../../resource-usage.js";
import { toUsage } from "./resource-usage-view.js";
import type { ResourceUsage } from "./resource-usage-view.js";

export interface GetHouseholdLimitsDependencies {
    groups: Pick<IGroupRepository, "findById">;
    memberships: Pick<IGroupMembershipRepository, "find" | "findActive" | "findByGroup">;
    users: Pick<IUserRepository, "findByIds">;
    budgets: Pick<IBudgetRepository, "search">;
    shoppingLists: Pick<IShoppingListRepository, "search">;
    loans: Pick<ILoanRepository, "search">;
    investments: Pick<IInvestmentRepository, "search">;
    householdDebts: Pick<IHouseholdDebtRepository, "countOpenByGroup">;
    invitations: Pick<IHouseholdInvitationRepository, "findPendingByGroup">;
    categories: CategoryResolver;
    ownCategories: Pick<IOwnCategoryRepository, "listByScope">;
    limits?: ResourceLimits;
    now?: () => Date;
}

export class GetHouseholdLimits {
    constructor(private readonly deps: GetHouseholdLimitsDependencies) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<ResourceUsage[]> {
        const { groups, memberships, users, budgets, shoppingLists, loans, investments, householdDebts } = this.deps;
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups,
            memberships,
        });
        const now = this.deps.now?.() ?? new Date();
        const [members, invitations, currentBudgets, lists, unsettled, active, debts, categories, own] =
            await Promise.all([
                countLivingMembers(memberships, users, group.id),
                this.deps.invitations.findPendingByGroup(group.id, now),
                countCurrentBudgets(budgets, group.id, now),
                countOpenShoppingLists(shoppingLists, group.id),
                countUnsettledLoans(loans, group.id),
                countActiveInvestments(investments, group.id),
                householdDebts.countOpenByGroup(group.id),
                this.deps.categories.list({ groupId: group.id }),
                this.deps.ownCategories.listByScope({ groupId: group.id }),
            ]);
        return toUsage(this.deps.limits ?? DEFAULT_RESOURCE_LIMITS, {
            household_members: members,
            household_invitations: invitations.length,
            budgets: currentBudgets,
            shopping_lists: lists,
            loans: unsettled,
            investments: active,
            household_debts: debts,
            household_categories: activeCategoryCount(categories),
            household_categories_total: own.filter((row) => row.base === null).length,
        });
    }
}
