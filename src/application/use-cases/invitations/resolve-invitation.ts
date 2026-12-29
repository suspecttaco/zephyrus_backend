import type { Group } from "../../../domain/entities/group.js";
import type { HouseholdInvitation } from "../../../domain/entities/household-invitation.js";
import { InvitationNotAvailableError } from "../../../domain/errors.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdInvitationRepository } from "../../../domain/repositories/household-invitation-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { effectiveHouseholdAdminIds } from "../../household-admins.js";
import { hashInvitationCode, normalizeInvitationCode } from "../../invitation-code.js";

export interface InvitationSources {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    users: IUserRepository;
    invitations: IHouseholdInvitationRepository;
}

// Todo código no utilizable falla igual: la respuesta no confirma que haya existido.
export async function findInvitationByCode(
    invitations: IHouseholdInvitationRepository,
    input: string,
): Promise<HouseholdInvitation> {
    const code = normalizeInvitationCode(input);
    const invitation = code === null ? null : await invitations.findByCodeHash(hashInvitationCode(code));
    if (!invitation) throw new InvitationNotAvailableError();
    return invitation;
}

export async function invitationHousehold(sources: InvitationSources, invitation: HouseholdInvitation): Promise<Group> {
    const group = await sources.groups.findById(invitation.groupId);
    if (!group) throw new InvitationNotAvailableError();
    return group;
}

// Quien dejó de administrar el hogar no deja una puerta abierta con sus invitaciones.
export async function assertInvitationUsable(
    sources: InvitationSources,
    invitation: HouseholdInvitation,
    now: Date,
): Promise<void> {
    const admins = invitation.isPending(now) ? await effectiveHouseholdAdminIds(sources, invitation.groupId) : [];
    if (!admins.includes(invitation.createdBy)) throw new InvitationNotAvailableError();
}
