import type { HouseholdInvitation } from "../../../domain/entities/household-invitation.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdInvitationRepository } from "../../../domain/repositories/household-invitation-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface InvitationView {
    invitation: HouseholdInvitation;
    creatorName: string;
}

export interface ListInvitationsDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    users: IUserRepository;
    invitations: IHouseholdInvitationRepository;
    now?: () => Date;
}

export class ListInvitations {
    constructor(private readonly deps: ListInvitationsDependencies) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<InvitationView[]> {
        const { groups, memberships, users, invitations } = this.deps;
        const { group } = await authorizeInGroup({
            context: input.context,
            groupId: input.groupId,
            permission: Permission.RESOURCE_MANAGE,
            groups,
            memberships,
        });
        const pending = await invitations.findPendingByGroup(group.id, this.deps.now?.() ?? new Date());
        const creators = await users.findByIds([...new Set(pending.map((invitation) => invitation.createdBy))]);
        const names = new Map(creators.map((user) => [user.id, user.name]));
        return pending.map((invitation) => ({ invitation, creatorName: names.get(invitation.createdBy) ?? "" }));
    }
}
