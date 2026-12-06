import type { Group } from "../../../domain/entities/group.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class GetGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<Group> {
        const access = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        return access.group;
    }
}
