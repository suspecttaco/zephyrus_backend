import type { InvitationRole } from "../../../domain/entities/household-invitation.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { InvitationThrottle } from "../../invitation-throttle.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { assertInvitationUsable, findInvitationByCode, invitationHousehold } from "./resolve-invitation.js";
import type { InvitationSources } from "./resolve-invitation.js";

export interface InvitationPreview {
    householdName: string;
    inviterName: string;
    role: InvitationRole;
    expiresAt: Date;
    alreadyMember: boolean;
}

export interface PreviewInvitationDependencies extends InvitationSources {
    throttle: InvitationThrottle;
    now?: () => Date;
}

export class PreviewInvitation {
    constructor(private readonly deps: PreviewInvitationDependencies) {}

    async execute(input: { context: AuthenticatedContext; code: string; ip: string }): Promise<InvitationPreview> {
        const { context } = input;
        assertPermission(context.role, Permission.RESOURCE_READ);
        await this.deps.throttle.assertAllowed(context.ownerUserId, input.ip);
        const invitation = await findInvitationByCode(this.deps.invitations, input.code);
        const group = await invitationHousehold(this.deps, invitation);
        await assertInvitationUsable(this.deps, invitation, this.deps.now?.() ?? new Date());
        const [inviter, membership] = await Promise.all([
            this.deps.users.findById(invitation.createdBy),
            this.deps.memberships.find(group.id, context.ownerUserId),
        ]);
        return {
            householdName: group.name,
            inviterName: inviter?.name ?? "",
            role: invitation.role,
            expiresAt: invitation.expiresAt,
            alreadyMember: membership !== null,
        };
    }
}
