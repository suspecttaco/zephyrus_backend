import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { Permission } from "../../../domain/permissions.js";
import { passThroughGroupViewCache } from "../../group-view-cache.js";
import type { GroupViewCache } from "../../group-view-cache.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { SimplifiedPayment } from "../simplify-debts.js";
import { computeGroupNets } from "./load-group-nets.js";
import { paymentPlan } from "./payment-plan.js";

export class GetGroupDebts {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly crossBalances: ICrossBalanceRepository,
        private readonly views: GroupViewCache = passThroughGroupViewCache,
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<SimplifiedPayment[]> {
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return this.views.read({ groupId: group.id, view: "debts" }, async () => {
            const nets = await computeGroupNets(
                { groups: this.groups, memberships: this.memberships, crossBalances: this.crossBalances },
                group.id,
            );
            return paymentPlan(nets);
        });
    }
}
