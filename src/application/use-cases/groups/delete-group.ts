import { LoanStatus } from "../../../domain/enums.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class DeleteGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly expenses: IExpenseRepository,
        private readonly settlements: ISettlementRepository,
        private readonly loans: Pick<ILoanRepository, "search">,
        private readonly unitOfWork: UnitOfWork,
        private readonly debts?: Pick<IHouseholdDebtRepository, "existsOpenInGroup">,
    ) {}

    execute(input: { context: AuthenticatedContext; groupId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            const { group } = await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups: this.groups,
                memberships: this.memberships,
            });
            const query = { groupId: group.id, page: 1, limit: 1 };
            if ((await this.expenses.search(query)).total > 0 || (await this.settlements.search(query)).total > 0) {
                throw new BusinessConflictError("the group still has active expenses or settlements");
            }
            if ((await this.loans.search({ ...query, status: LoanStatus.ACTIVE })).total > 0) {
                throw new BusinessConflictError("the group still has pending loans");
            }
            if (await this.debts?.existsOpenInGroup(group.id)) {
                throw new BusinessConflictError("the group still has open household debts");
            }
            await this.groups.softDelete(group.id, new Date());
        });
    }
}
