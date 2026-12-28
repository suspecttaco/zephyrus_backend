import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { isLastHouseholdAdmin } from "../../household-admins.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertNoMemberDependents } from "./group-dependents.js";
import type { MemberDependencyRepositories } from "./group-dependents.js";

export class RemoveMember {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly users: Pick<IUserRepository, "findByIds">,
        private readonly dependencies: MemberDependencyRepositories,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { context: AuthenticatedContext; groupId: string; userId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            const userId = input.userId.toLowerCase();
            const leaving = userId === input.context.ownerUserId;
            const { group } = await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: leaving ? Permission.RESOURCE_READ : Permission.RESOURCE_MANAGE,
                groups: this.groups,
                memberships: this.memberships,
            });
            const target = await this.memberships.find(group.id, userId);
            if (!target) throw new NotFoundError("member not found in this group");

            const sources = { memberships: this.memberships, users: this.users };
            if (await isLastHouseholdAdmin(sources, group.id, userId)) {
                throw new BusinessConflictError("the last group admin cannot be removed");
            }
            await assertNoMemberDependents(this.dependencies, group.id, userId);
            await this.memberships.remove(group.id, userId);
        });
    }
}
