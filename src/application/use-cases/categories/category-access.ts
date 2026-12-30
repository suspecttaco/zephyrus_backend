import type { CategoryScope } from "../../../domain/category-list.js";
import type { LimitedResource } from "../../../domain/errors.js";
import { assertPermission, Permission } from "../../../domain/permissions.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroup, authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface CategoryAccess {
    readonly resources: { active: LimitedResource; total: LimitedResource };
    read(context: AuthenticatedContext, targetId: string): Promise<CategoryScope>;
    // Deja el ámbito bloqueado hasta el commit: el tope y la unicidad se comprueban sin carreras.
    lockForWrite(context: AuthenticatedContext, targetId: string): Promise<CategoryScope>;
    blockingUses(scope: CategoryScope, categoryId: string, now: Date): Promise<number>;
}

export class HouseholdCategoryAccess implements CategoryAccess {
    readonly resources = { active: "household_categories", total: "household_categories_total" } as const;

    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly budgets: Pick<IBudgetRepository, "search">,
    ) {}

    async read(context: AuthenticatedContext, groupId: string): Promise<CategoryScope> {
        const { group } = await authorizeInGroup(this.request(context, groupId, Permission.RESOURCE_READ));
        return { groupId: group.id };
    }

    async lockForWrite(context: AuthenticatedContext, groupId: string): Promise<CategoryScope> {
        const { group } = await authorizeInGroupLocked(this.request(context, groupId, Permission.RESOURCE_MANAGE));
        return { groupId: group.id };
    }

    async blockingUses(scope: CategoryScope, categoryId: string, now: Date): Promise<number> {
        if (!("groupId" in scope)) return 0;
        const current = { groupId: scope.groupId, categoryId, from: now, page: 1, limit: 1 };
        return (await this.budgets.search(current)).total;
    }

    private request(context: AuthenticatedContext, groupId: string, permission: Permission) {
        return { context, groupId, permission, groups: this.groups, memberships: this.memberships };
    }
}

// Las personales son siempre las del solicitante: `targetId` no interviene.
export class PersonalCategoryAccess implements CategoryAccess {
    readonly resources = { active: "personal_categories", total: "personal_categories_total" } as const;

    constructor(
        private readonly users: Pick<IUserRepository, "findByIdForQuota">,
        private readonly payments: Pick<IRecurringPaymentRepository, "lockOwner" | "search">,
        private readonly accounts: Pick<IAccountRepository, "findByUser">,
        private readonly purchases: Pick<IInstallmentPurchaseRepository, "countActiveByCategory">,
    ) {}

    read(context: AuthenticatedContext): Promise<CategoryScope> {
        assertPermission(context.role, Permission.RESOURCE_READ);
        return Promise.resolve({ userId: context.ownerUserId });
    }

    async lockForWrite(context: AuthenticatedContext): Promise<CategoryScope> {
        assertPermission(context.role, Permission.RESOURCE_WRITE_OWN);
        await this.users.findByIdForQuota(context.ownerUserId);
        // El mismo bloqueo que toman las altas y ediciones de pagos recurrentes.
        await this.payments.lockOwner(context.ownerUserId);
        return { userId: context.ownerUserId };
    }

    async blockingUses(scope: CategoryScope, categoryId: string): Promise<number> {
        if (!("userId" in scope)) return 0;
        const current = { userId: scope.userId, category: categoryId, page: 1, limit: 1 };
        const cards = (await this.accounts.findByUser(scope.userId)).map((account) => account.id);
        const purchases = await this.purchases.countActiveByCategory(cards, categoryId);
        return (await this.payments.search(current)).total + purchases;
    }
}
