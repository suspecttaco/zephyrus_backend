import { GroupMembership } from "../../../domain/entities/group-membership.js";
import type { User } from "../../../domain/entities/user.js";
import { GroupRole } from "../../../domain/enums.js";
import {
    DuplicateGroupMembershipError,
    MemberNotAddableError,
    NotFoundError,
    TooManyAttemptsError,
    UnprocessableEntityError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroup, authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { MemberEmailThrottle } from "../../member-email-throttle.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { MemberView } from "./member-view.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countLivingMembers } from "../../resource-usage.js";

export class AddMember {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly users: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly emailThrottle: MemberEmailThrottle,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        userId?: string;
        email?: string;
        role?: GroupRole;
        ip: string;
    }): Promise<MemberView> {
        const { email } = input;
        if (email !== undefined) await this.consumeEmailQuota(input);
        return this.unitOfWork.run(async () => {
            const { group } = await this.authorize(input, authorizeInGroupLocked);
            const user = email === undefined ? await this.userById(input.userId ?? "") : await this.userByEmail(email);
            if (await this.memberships.find(group.id, user.id)) {
                throw new DuplicateGroupMembershipError("user already belongs to this group");
            }
            if (email !== undefined && user.emailVerifiedAt === null) {
                throw new MemberNotAddableError("email_not_verified");
            }
            const living = await countLivingMembers(this.memberships, this.users, group.id);
            assertWithinLimit("household_members", living, this.limits);
            await this.lockNewMember(user.id);
            assertWithinLimit("households", (await this.groups.findByUser(user.id)).length, this.limits);
            const membership = new GroupMembership({
                groupId: group.id,
                userId: user.id,
                role: input.role ?? GroupRole.MEMBER,
            });
            try {
                await this.memberships.insert(membership);
            } catch (error) {
                if (error instanceof UniqueConstraintViolationError) {
                    throw new DuplicateGroupMembershipError("user already belongs to this group");
                }
                throw error;
            }
            return { membership, user };
        });
    }

    // Hogar antes que usuario, el mismo orden que el borrado de la cuenta; que se borrara entretanto se revisa aquí.
    private async lockNewMember(userId: string): Promise<void> {
        const current = await this.users.findByIdForQuota(userId);
        if (!current || current.isDeleted()) throw new UnprocessableEntityError("the user does not exist");
    }

    // Fuera de la unidad de trabajo para no llamar al almacén con el hogar bloqueado; antes se autoriza para que
    // quien no puede añadir no consuma límite.
    private async consumeEmailQuota(input: { context: AuthenticatedContext; groupId: string; ip: string }) {
        await this.authorize(input, authorizeInGroup);
        const retryAfter = await this.emailThrottle.consume(input.context.ownerUserId, input.ip);
        if (retryAfter > 0) throw new TooManyAttemptsError(retryAfter);
    }

    private async userById(id: string): Promise<User> {
        const user = await this.users.findById(id);
        if (!user || user.isDeleted()) throw new UnprocessableEntityError("the user does not exist");
        return user;
    }

    private async userByEmail(email: string): Promise<User> {
        const user = await this.users.findByEmail(email);
        if (!user || user.isDeleted()) throw new MemberNotAddableError("user_not_found");
        return user;
    }

    private async authorize(
        input: { context: AuthenticatedContext; groupId: string },
        guard: typeof authorizeInGroupLocked | typeof authorizeInGroup,
    ) {
        try {
            return await guard({
                context: input.context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_MANAGE,
                groups: this.groups,
                memberships: this.memberships,
            });
        } catch (error) {
            // Alta bajo un hogar que existió pero fue eliminado: el padre ya no admite hijos (422), no es un 404 de ruta.
            const groupId = input.groupId.toLowerCase();
            if (
                error instanceof NotFoundError &&
                isUuid(groupId) &&
                (await this.groups.findById(groupId, { includeDeleted: true }))
            ) {
                throw new UnprocessableEntityError("the group is deleted");
            }
            throw error;
        }
    }
}
