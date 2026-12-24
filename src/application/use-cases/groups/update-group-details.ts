import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { viewGroups, type GroupView } from "./group-view.js";

export class UpdateGroupDetails {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        changes: { name?: string; description?: string | null };
    }): Promise<GroupView> {
        return this.unitOfWork.run(async () => {
            const { group } = await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups: this.groups,
                memberships: this.memberships,
            });
            group.update(input.changes);
            await this.groups.save(group);
            const [view] = await viewGroups(this.memberships, [group], input.context.ownerUserId);
            return view;
        });
    }
}
