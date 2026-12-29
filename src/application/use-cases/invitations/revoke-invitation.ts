import { NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdInvitationRepository } from "../../../domain/repositories/household-invitation-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface RevokeInvitationDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    invitations: IHouseholdInvitationRepository;
    unitOfWork: UnitOfWork;
    now?: () => Date;
}

export class RevokeInvitation {
    constructor(private readonly deps: RevokeInvitationDependencies) {}

    execute(input: { context: AuthenticatedContext; groupId: string; invitationId: string }): Promise<void> {
        const { groups, memberships, invitations, unitOfWork } = this.deps;
        return unitOfWork.run(async () => {
            const { group } = await authorizeInGroupLocked({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups,
                memberships,
            });
            const id = input.invitationId.toLowerCase();
            const invitation = isUuid(id) ? await invitations.findById(id) : null;
            if (invitation?.groupId !== group.id) throw new NotFoundError("invitation not found in this group");
            const now = this.deps.now?.() ?? new Date();
            if (invitation.isPending(now)) await invitations.save(invitation.revoke(now));
        });
    }
}
