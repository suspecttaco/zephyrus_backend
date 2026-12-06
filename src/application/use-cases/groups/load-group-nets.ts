import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { netsFromCrossBalances } from "../../net-balances.js";
import type { PersonNet } from "../simplify-debts.js";

export interface GroupNetsSources {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    crossBalances: ICrossBalanceRepository;
}

export async function computeGroupNets(sources: GroupNetsSources, groupId: string): Promise<PersonNet[]> {
    const rows = await sources.crossBalances.findByGroup(groupId);
    const members = await sources.memberships.findByGroup(groupId);
    return netsFromCrossBalances(
        rows,
        members.map((member) => member.userId),
    );
}
