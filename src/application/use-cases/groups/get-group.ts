import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { viewGroups, type GroupView } from "./group-view.js";

export class GetGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<GroupView> {
        const access = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_READ,
            groups: this.groups,
            memberships: this.memberships,
        });
        const [view] = await viewGroups(this.memberships, [access.group], input.context.ownerUserId);
        return view;
    }
}
