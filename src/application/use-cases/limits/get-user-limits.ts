import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { activeCategoryCount } from "../../../domain/category-list.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countActivePurchases } from "../../resource-usage.js";
import type { WriteQuota, WriteQuotaUsage } from "../../write-quota.js";
import { toUsage } from "./resource-usage-view.js";
import type { ResourceUsage } from "./resource-usage-view.js";

export interface UserLimits {
    writes: WriteQuotaUsage | null;
    resources: ResourceUsage[];
}

export interface GetUserLimitsDependencies {
    accounts: Pick<IAccountRepository, "findByUser">;
    groups: Pick<IGroupRepository, "findByUser">;
    purchases: Pick<IInstallmentPurchaseRepository, "countByAccounts">;
    contacts: Pick<IContactRepository, "countByOwner">;
    recurringPayments: Pick<IRecurringPaymentRepository, "countByUser">;
    personalDebts: Pick<IPersonalDebtRepository, "countOpenByCreditor">;
    categories: CategoryResolver;
    ownCategories: Pick<IOwnCategoryRepository, "listByScope">;
    writeQuota?: Pick<WriteQuota, "read">;
    limits?: ResourceLimits;
}

export class GetUserLimits {
    constructor(private readonly deps: GetUserLimitsDependencies) {}

    async execute({ context }: { context: AuthenticatedContext }): Promise<UserLimits> {
        const { accounts, groups, purchases, contacts, recurringPayments, personalDebts } = this.deps;
        const userId = context.ownerUserId;
        const [writes, ownAccounts, households, activePurchases, contactCounts, recurring, debts, categories, own] =
            await Promise.all([
                this.deps.writeQuota?.read(userId) ?? null,
                accounts.findByUser(userId),
                groups.findByUser(userId),
                countActivePurchases(accounts, purchases, userId),
                contacts.countByOwner(userId),
                recurringPayments.countByUser(userId),
                personalDebts.countOpenByCreditor(userId),
                this.deps.categories.list({ userId }),
                this.deps.ownCategories.listByScope({ userId }),
            ]);
        const limits = this.deps.limits ?? DEFAULT_RESOURCE_LIMITS;
        return {
            writes,
            resources: toUsage(limits, {
                accounts: ownAccounts.length,
                households: households.length,
                installment_purchases: activePurchases,
                contacts_active: contactCounts.active,
                contacts_total: contactCounts.total,
                recurring_payments: recurring,
                personal_debts: debts,
                personal_categories: activeCategoryCount(categories),
                personal_categories_total: own.filter((row) => row.base === null).length,
            }),
        };
    }
}
