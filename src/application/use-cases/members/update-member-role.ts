import { GroupMembership } from "../../../domain/entities/group-membership.js";
import type { GroupRole } from "../../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { isLastHouseholdAdmin } from "../../household-admins.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { viewMembers, type MemberView } from "./member-view.js";

export class UpdateMemberRole {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly users: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        userId: string;
        role: GroupRole;
    }): Promise<MemberView> {
        return this.unitOfWork.run(async () => {
            const [view] = await viewMembers(this.users, [await this.apply(input)]);
            return view;
        });
    }

    private async apply(input: {
        context: AuthenticatedContext;
        groupId: string;
        userId: string;
        role: GroupRole;
    }): Promise<GroupMembership> {
        const { group } = await authorizeInGroupLocked({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_MANAGE,
            groups: this.groups,
            memberships: this.memberships,
        });
        const target = await this.memberships.find(group.id, input.userId.toLowerCase());
        if (!target) throw new NotFoundError("member not found in this group");
        if (target.role === input.role) return target;
        if (!(await this.memberships.findActive(group.id, target.userId))) {
            throw new BusinessConflictError("the account was deleted");
        }

        const sources = { memberships: this.memberships, users: this.users };
        if (await isLastHouseholdAdmin(sources, group.id, target.userId)) {
            throw new BusinessConflictError("the last group admin cannot be demoted");
        }
        const updated = GroupMembership.restore({
            groupId: target.groupId,
            userId: target.userId,
            role: input.role,
            joinedAt: target.joinedAt,
        });
        await this.memberships.save(updated);
        return updated;
    }
}
