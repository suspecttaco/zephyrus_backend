import { UserRole } from "../../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IExpenseRequestRepository } from "../../../domain/repositories/expense-request-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import type { IUserPreferencesRepository } from "../../../domain/repositories/user-preferences-repository.js";
import type { IRefreshSessionRepository } from "../../../domain/repositories/refresh-session-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface DeleteUserRepositories {
    users: IUserRepository;
    accounts: IAccountRepository;
    contacts: IContactRepository;
    debts?: Pick<IPersonalDebtRepository, "existsAsCreditor">;
    householdDebts?: Pick<IHouseholdDebtRepository, "existsForUser">;
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    expenses: IExpenseRepository;
    participations: IExpenseParticipationRepository;
    settlements: ISettlementRepository;
    sessions?: Pick<IRefreshSessionRepository, "deleteByUser">;
    preferences?: Pick<IUserPreferencesRepository, "deleteByUser">;
    expenseRequests?: Pick<IExpenseRequestRepository, "deleteByUser">;
    accountTokens?: Pick<IAccountTokenRepository, "deleteByUser">;
}

export class DeleteUser {
    constructor(
        private readonly repositories: DeleteUserRepositories,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { context: AuthenticatedContext; userId: string }): Promise<void> {
        assertPermission(input.context.role, Permission.USERS_CHANGE_ROLE);
        const { users } = this.repositories;

        return this.unitOfWork.run(async () => {
            // Bloquear a los administradores serializa bajas concurrentes: dos administradores no pueden borrarse a la vez.
            const adminIds = await users.lockIdsByRole(UserRole.HOUSEHOLD_ADMIN);
            const id = input.userId.toLowerCase();
            const target = isUuid(id) ? await users.findById(id) : null;
            if (!target) throw new NotFoundError("user not found");

            if (target.id === input.context.ownerUserId) {
                throw new BusinessConflictError("a user cannot delete themselves");
            }
            if (target.role === UserRole.HOUSEHOLD_ADMIN && adminIds.length <= 1) {
                throw new BusinessConflictError("the last household admin cannot be deleted");
            }
            if (await this.isReferenced(target.id)) {
                throw new BusinessConflictError("the user is still referenced by other records");
            }
            await this.repositories.sessions?.deleteByUser(target.id);
            await this.repositories.preferences?.deleteByUser(target.id);
            await this.repositories.expenseRequests?.deleteByUser(target.id);
            await this.repositories.accountTokens?.deleteByUser(target.id);
            await users.delete(target.id);
        });
    }

    private async isReferenced(userId: string): Promise<boolean> {
        const { accounts, contacts, groups, memberships, expenses, participations, settlements } = this.repositories;
        const one = { page: 1, limit: 1, includeDeleted: true };
        if ((await accounts.findByUser(userId)).length > 0) return true;
        if ((await memberships.findByUser(userId)).length > 0) return true;
        if ((await contacts.countByOwner(userId)).total > 0) return true;
        if (this.repositories.debts && (await this.repositories.debts.existsAsCreditor(userId))) return true;
        if (this.repositories.householdDebts && (await this.repositories.householdDebts.existsForUser(userId))) {
            return true;
        }
        const counts = await Promise.all([
            groups.list({ createdBy: userId, ...one }),
            expenses.search({ paidBy: userId, ...one }),
            participations.list({ userId, ...one }),
            settlements.search({ fromUserId: userId, ...one }),
            settlements.search({ toUserId: userId, ...one }),
        ]);
        return counts.some((result) => result.total > 0);
    }
}
