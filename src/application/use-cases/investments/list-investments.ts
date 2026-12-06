import type { Investment } from "../../../domain/entities/investment.js";
import type { InvestmentStatus } from "../../../domain/enums.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInvestmentRepository, InvestmentSortField } from "../../../domain/repositories/investment-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListInvestments {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly investments: IInvestmentRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        status?: InvestmentStatus;
        query: PageQuery & SortQuery<InvestmentSortField>;
    }): Promise<Page<Investment>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return this.investments.search({ ...input.query, groupId: group.id, status: input.status });
    }
}
