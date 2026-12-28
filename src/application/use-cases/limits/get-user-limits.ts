import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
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
    writeQuota?: Pick<WriteQuota, "read">;
    limits?: ResourceLimits;
}

export class GetUserLimits {
    constructor(private readonly deps: GetUserLimitsDependencies) {}

    async execute({ context }: { context: AuthenticatedContext }): Promise<UserLimits> {
        const { accounts, groups, purchases, contacts, recurringPayments, personalDebts } = this.deps;
        const userId = context.ownerUserId;
        const [writes, ownAccounts, households, activePurchases, contactCounts, recurring, debts] = await Promise.all([
            this.deps.writeQuota?.read(userId) ?? null,
            accounts.findByUser(userId),
            groups.findByUser(userId),
            countActivePurchases(accounts, purchases, userId),
            contacts.countByOwner(userId),
            recurringPayments.countByUser(userId),
            personalDebts.countOpenByCreditor(userId),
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
            }),
        };
    }
}
