import { GroupMembership } from "../../../domain/entities/group-membership.js";
import { GroupRole } from "../../../domain/enums.js";
import {
    DuplicateGroupMembershipError,
    NotFoundError,
    UnprocessableEntityError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class AddMember {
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
        role?: GroupRole;
    }): Promise<GroupMembership> {
        return this.unitOfWork.run(async () => {
            const { group } = await this.authorize(input);
            if (!(await this.users.findById(input.userId))) {
                throw new UnprocessableEntityError("the user does not exist");
            }
            if (await this.memberships.find(group.id, input.userId)) {
                throw new DuplicateGroupMembershipError("user already belongs to this group");
            }
            const membership = new GroupMembership({
                groupId: group.id,
                userId: input.userId,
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
            return membership;
        });
    }

    private async authorize(input: { context: AuthenticatedContext; groupId: string }) {
        try {
            return await authorizeInGroupLocked({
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
