import { randomUUID } from "node:crypto";
import { HouseholdInvitation } from "../../../domain/entities/household-invitation.js";
import type { InvitationRole } from "../../../domain/entities/household-invitation.js";
import { GroupRole } from "../../../domain/enums.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdInvitationRepository } from "../../../domain/repositories/household-invitation-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { formatInvitationCode, generateInvitationCode, hashInvitationCode } from "../../invitation-code.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countLivingMembers } from "../../resource-usage.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface CreateInvitationDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    users: IUserRepository;
    invitations: IHouseholdInvitationRepository;
    unitOfWork: UnitOfWork;
    limits?: ResourceLimits;
    now?: () => Date;
}

export class CreateInvitation {
    constructor(private readonly deps: CreateInvitationDependencies) {}

    execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        role?: InvitationRole;
    }): Promise<{ invitation: HouseholdInvitation; code: string }> {
        const { groups, memberships, users, invitations, unitOfWork } = this.deps;
        const limits = this.deps.limits ?? DEFAULT_RESOURCE_LIMITS;
        return unitOfWork.run(async () => {
            const { group } = await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups,
                memberships,
            });
            const now = this.deps.now?.() ?? new Date();
            const living = await countLivingMembers(memberships, users, group.id);
            assertWithinLimit("household_members", living, limits);
            const pending = await invitations.findPendingByGroup(group.id, now);
            assertWithinLimit("household_invitations", pending.length, limits);
            const code = generateInvitationCode();
            const invitation = HouseholdInvitation.issue({
                id: randomUUID(),
                groupId: group.id,
                createdBy: input.context.ownerUserId,
                role: input.role ?? GroupRole.MEMBER,
                codeHash: hashInvitationCode(code),
                now,
            });
            await invitations.insert(invitation);
            return { invitation, code: formatInvitationCode(code) };
        });
    }
}
