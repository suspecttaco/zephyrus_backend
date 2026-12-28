import type { GroupRole, UserRole } from "../../../domain/enums.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { effectiveHouseholdAdminIds } from "../../household-admins.js";

export interface OrphanHousehold {
    groupId: string;
    members: { userId: string; groupRole: GroupRole; role: UserRole }[];
}

const PAGE_SIZE = 100;

export class ListOrphanHouseholds {
    constructor(
        private readonly groups: Pick<IGroupRepository, "list">,
        private readonly memberships: Pick<IGroupMembershipRepository, "findByGroup">,
        private readonly users: Pick<IUserRepository, "findByIds">,
    ) {}

    async execute(): Promise<OrphanHousehold[]> {
        const orphans: OrphanHousehold[] = [];
        const sources = { memberships: this.memberships, users: this.users };
        for (let page = 1; ; page += 1) {
            const { items } = await this.groups.list({ page, limit: PAGE_SIZE, sortBy: "id", order: "asc" });
            for (const group of items) {
                if ((await effectiveHouseholdAdminIds(sources, group.id)).length > 0) continue;
                orphans.push({ groupId: group.id, members: await this.aliveMembers(group.id) });
            }
            if (items.length < PAGE_SIZE) return orphans;
        }
    }

    private async aliveMembers(groupId: string): Promise<OrphanHousehold["members"]> {
        const members = await this.memberships.findByGroup(groupId);
        const users = await this.users.findByIds(members.map((member) => member.userId));
        const roles = new Map(users.filter((user) => !user.isDeleted()).map((user) => [user.id, user.role]));
        return members.flatMap((member) => {
            const role = roles.get(member.userId);
            return role === undefined ? [] : [{ userId: member.userId, groupRole: member.role, role }];
        });
    }
}
