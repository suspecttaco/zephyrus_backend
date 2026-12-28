import { GroupMembership } from "../../../domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { effectiveHouseholdAdminIds } from "../../household-admins.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertGrantable } from "./grant-system-admin.js";

export interface AssignGroupAdminResult {
    outcome: "granted" | "dry_run";
    groupId: string;
    userId: string;
    previousRole: GroupRole;
    role: GroupRole;
}

export class AssignGroupAdmin {
    constructor(
        private readonly groups: Pick<IGroupRepository, "findById" | "lockForUpdate">,
        private readonly memberships: Pick<IGroupMembershipRepository, "find" | "findByGroup" | "save">,
        private readonly users: Pick<IUserRepository, "findByIdForUpdate" | "findByIds">,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: { groupId: string; userId: string; confirm: boolean }): Promise<AssignGroupAdminResult> {
        const groupId = input.groupId.toLowerCase();
        const userId = input.userId.toLowerCase();
        return this.unitOfWork.run(async () => {
            if (!isUuid(groupId) || !(await this.groups.findById(groupId))) {
                throw new NotFoundError("group not found");
            }
            await this.groups.lockForUpdate(groupId);
            const sources = { memberships: this.memberships, users: this.users };
            if ((await effectiveHouseholdAdminIds(sources, groupId)).length > 0) {
                throw new BusinessConflictError("the household already has an admin");
            }
            const user = isUuid(userId) ? await this.users.findByIdForUpdate(userId) : null;
            assertGrantable(user);
            if (user.role === UserRole.READER) {
                throw new BusinessConflictError("a reader account cannot manage a household");
            }
            const membership = await this.memberships.find(groupId, userId);
            if (!membership) throw new NotFoundError("member not found");

            const result = { groupId, userId, previousRole: membership.role, role: GroupRole.GROUP_ADMIN };
            if (!input.confirm) return { ...result, outcome: "dry_run" };
            await this.memberships.save(
                GroupMembership.restore({
                    groupId,
                    userId,
                    role: GroupRole.GROUP_ADMIN,
                    joinedAt: membership.joinedAt,
                }),
            );
            return { ...result, outcome: "granted" };
        });
    }
}
