import type { Group } from "../../../domain/entities/group.js";
import { GroupMembership } from "../../../domain/entities/group-membership.js";
import type { HouseholdInvitation } from "../../../domain/entities/household-invitation.js";
import {
    DuplicateGroupMembershipError,
    InvitationNotAvailableError,
    UnauthenticatedError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { InvitationThrottle } from "../../invitation-throttle.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countLivingMembers } from "../../resource-usage.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { viewGroups, type GroupView } from "../groups/group-view.js";
import { assertInvitationUsable, findInvitationByCode, invitationHousehold } from "./resolve-invitation.js";
import type { InvitationSources } from "./resolve-invitation.js";

export interface AcceptInvitationDependencies extends InvitationSources {
    throttle: InvitationThrottle;
    unitOfWork: UnitOfWork;
    limits?: ResourceLimits;
    now?: () => Date;
}

export class AcceptInvitation {
    constructor(private readonly deps: AcceptInvitationDependencies) {}

    async execute(input: { context: AuthenticatedContext; code: string; ip: string }): Promise<GroupView> {
        const { context } = input;
        assertPermission(context.role, Permission.RESOURCE_READ);
        // Fuera de la unidad de trabajo para no llamar al almacén con el hogar bloqueado.
        await this.deps.throttle.assertAllowed(context.ownerUserId, input.ip);
        const found = await findInvitationByCode(this.deps.invitations, input.code);
        return this.deps.unitOfWork.run(async () => {
            const { groups, memberships, invitations } = this.deps;
            const userId = context.ownerUserId;
            await groups.lockForUpdate(found.groupId);
            const invitation = await invitations.findById(found.id);
            if (!invitation) throw new InvitationNotAvailableError();
            const group = await invitationHousehold(this.deps, invitation);
            const membership = await memberships.find(group.id, userId);
            if (invitation.usedBy !== userId || !membership) await this.join(invitation, group, userId, membership);
            const [view] = await viewGroups(memberships, [group], userId);
            return view;
        });
    }

    private async join(
        invitation: HouseholdInvitation,
        group: Group,
        userId: string,
        current: GroupMembership | null,
    ): Promise<void> {
        const { groups, memberships, users, invitations } = this.deps;
        const limits = this.deps.limits ?? DEFAULT_RESOURCE_LIMITS;
        const now = this.deps.now?.() ?? new Date();
        await assertInvitationUsable(this.deps, invitation, now);
        if (current) throw alreadyMember();
        assertWithinLimit("household_members", await countLivingMembers(memberships, users, group.id), limits);
        // Hogar antes que usuario, el mismo orden que el borrado de la cuenta; que se borrara entretanto se revisa aquí.
        const user = await users.findByIdForQuota(userId);
        if (!user || user.isDeleted()) throw new UnauthenticatedError("account no longer exists");
        assertWithinLimit("households", (await groups.findByUser(userId)).length, limits);
        try {
            await memberships.insert(new GroupMembership({ groupId: group.id, userId, role: invitation.role }));
        } catch (error) {
            if (error instanceof UniqueConstraintViolationError) throw alreadyMember();
            throw error;
        }
        await invitations.save(invitation.use(userId, now));
    }
}

function alreadyMember(): DuplicateGroupMembershipError {
    return new DuplicateGroupMembershipError("user already belongs to this group");
}
