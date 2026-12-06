import type { Loan } from "../../../domain/entities/loan.js";
import type { LoanStatus } from "../../../domain/enums.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { ILoanRepository, LoanSortField } from "../../../domain/repositories/loan-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListLoans {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly loans: ILoanRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        lenderId?: string;
        borrowerId?: string;
        status?: LoanStatus;
        query: PageQuery & SortQuery<LoanSortField>;
    }): Promise<Page<Loan>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return this.loans.search({
            ...input.query,
            groupId: group.id,
            lenderId: input.lenderId,
            borrowerId: input.borrowerId,
            status: input.status,
        });
    }
}
