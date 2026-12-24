import { randomUUID } from "node:crypto";
import { Group } from "../../../domain/entities/group.js";
import { GroupMembership } from "../../../domain/entities/group-membership.js";
import { GroupRole } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { GroupView } from "./group-view.js";

export class CreateGroupForUser {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        name: string;
        description?: string | null;
    }): Promise<GroupView> {
        assertPermission(input.context.role, Permission.RESOURCE_WRITE_OWN);
        const group = Group.create({
            id: randomUUID(),
            name: input.name,
            description: input.description,
            createdBy: input.context.ownerUserId,
        });
        await this.unitOfWork.run(async () => {
            await this.groups.save(group);
            await this.memberships.save(
                new GroupMembership({
                    groupId: group.id,
                    userId: input.context.ownerUserId,
                    role: GroupRole.GROUP_ADMIN,
                }),
            );
        });
        return { group, myRole: GroupRole.GROUP_ADMIN, memberCount: 1 };
    }
}
