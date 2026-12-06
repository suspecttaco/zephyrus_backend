import type { CrossBalanceDebt } from "../../../domain/entities/cross-balance.js";
import { Permission } from "../../../domain/permissions.js";
import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { passThroughGroupViewCache } from "../../group-view-cache.js";
import type { GroupViewCache } from "../../group-view-cache.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class GetGroupBalance {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly crossBalances: ICrossBalanceRepository,
        private readonly views: GroupViewCache = passThroughGroupViewCache,
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<CrossBalanceDebt[]> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return this.views.read({ groupId: group.id, view: "balance" }, () => this.compute(group.id));
    }

    private async compute(groupId: string): Promise<CrossBalanceDebt[]> {
        const debts: CrossBalanceDebt[] = [];
        for (const balance of await this.crossBalances.findByGroup(groupId)) {
            const debt = balance.debt();
            if (debt) debts.push(debt);
        }
        return debts.sort(
            (left, right) =>
                right.amount.amountInCents - left.amount.amountInCents ||
                compare(left.debtorId, right.debtorId) ||
                compare(left.creditorId, right.creditorId),
        );
    }
}

function compare(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}
