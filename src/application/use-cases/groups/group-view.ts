import type { Group } from "../../../domain/entities/group.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { GroupRole } from "../../../domain/enums.js";

export interface GroupView {
    group: Group;
    myRole: GroupRole | null;
    memberCount: number;
}

export async function viewGroups(
    memberships: IGroupMembershipRepository,
    groups: readonly Group[],
    userId: string,
): Promise<GroupView[]> {
    const summaries = await memberships.summarizeByGroups(
        groups.map((group) => group.id),
        userId,
    );
    return groups.map((group) => {
        const summary = summaries.get(group.id);
        return { group, myRole: summary?.myRole ?? null, memberCount: summary?.memberCount ?? 0 };
    });
}
