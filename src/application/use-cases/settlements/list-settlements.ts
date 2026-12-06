import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import type { SettlementStatus } from "../../../domain/enums.js";
import { CLOSED_SETTLEMENT_STATUSES, PENDING_SETTLEMENT_STATUSES } from "../../../domain/settlement-status-groups.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { ISettlementRepository, SettlementSortField } from "../../../domain/repositories/settlement-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

function statusesFor(pending: boolean | undefined): readonly SettlementStatus[] | undefined {
    if (pending === undefined) return undefined;
    return pending ? PENDING_SETTLEMENT_STATUSES : CLOSED_SETTLEMENT_STATUSES;
}

export class ListSettlements {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly settlements: ISettlementRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        fromUserId?: string;
        toUserId?: string;
        status?: SettlementStatus;
        pending?: boolean;
        query: PageQuery & SortQuery<SettlementSortField>;
    }): Promise<Page<SettlementPayment>> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return this.settlements.search({
            ...input.query,
            groupId: group.id,
            fromUserId: input.fromUserId,
            toUserId: input.toUserId,
            status: input.status,
            statuses: statusesFor(input.pending),
        });
    }
}
