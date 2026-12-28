import type { User } from "../../domain/entities/user.js";
import { UserRole } from "../../domain/enums.js";
import { BusinessConflictError, NotFoundError, UnauthenticatedError } from "../../domain/errors.js";
import { Permission, assertPermission } from "../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { userRoleSnapshot } from "../event-snapshots.js";
import { effectiveHouseholdAdminIds } from "../household-admins.js";
import type { AuthenticatedContext } from "../request-context.js";
import type { UnitOfWork } from "../unit-of-work.js";

export interface ChangeUserRoleResult {
    user: User;
    previousRole: UserRole;
    changed: boolean;
}

export class ChangeUserRole {
    constructor(
        private readonly userRepository: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly households: {
            groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
            memberships: Pick<IGroupMembershipRepository, "findByGroup" | "findByUser">;
        },
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        userId: string;
        role: UserRole;
    }): Promise<ChangeUserRoleResult> {
        assertPermission(input.context.role, Permission.USERS_CHANGE_ROLE);

        return this.unitOfWork.run(async () => {
            // Bloquear a los administradores serializa los cambios concurrentes; los permisos del actor se
            // vuelven a comprobar después con su rol vigente, no con el de authenticate.
            const adminIds = await this.userRepository.lockIdsByRole(UserRole.SYSTEM_ADMIN);

            const actor = await this.userRepository.findById(input.context.ownerUserId);
            if (!actor) throw new UnauthenticatedError("unauthenticated");
            assertPermission(actor.role, Permission.USERS_CHANGE_ROLE);

            const targetId = input.userId.toLowerCase();
            const demotesToReader = input.role === UserRole.READER;
            // Hogares antes que la fila del usuario, el mismo orden que el borrado de cuentas.
            if (demotesToReader) await this.lockHouseholds(targetId);
            const target = await this.userRepository.findByIdForUpdate(targetId);
            if (!target || target.isDeleted()) throw new NotFoundError("user not found");
            // Un alta de miembro confirmada antes de tomar la fila también cuenta.
            if (demotesToReader) await this.lockHouseholds(targetId);

            if (target.id === actor.id) throw new BusinessConflictError("a user cannot change their own role");
            if (target.role === input.role) return { user: target, previousRole: target.role, changed: false };
            if (target.role === UserRole.SYSTEM_ADMIN && adminIds.length <= 1) {
                throw new BusinessConflictError("the last system admin cannot be demoted");
            }
            if (demotesToReader && (await this.isOnlyAdminOfAHousehold(target.id))) {
                throw new BusinessConflictError("the only admin of a household cannot become a reader");
            }

            const updated = target.withRole(input.role);
            await this.userRepository.save(updated);
            await this.domainEvents.record({
                type: DomainEventType.USER_ROLE_CHANGED,
                aggregateId: updated.id,
                groupId: null,
                context: input.context,
                payload: { previousRole: target.role, role: updated.role },
                before: userRoleSnapshot(target),
                after: userRoleSnapshot(updated),
            });
            return { user: updated, previousRole: target.role, changed: true };
        });
    }

    private async lockHouseholds(userId: string): Promise<void> {
        const memberships = await this.households.memberships.findByUser(userId);
        for (const groupId of memberships.map((membership) => membership.groupId).sort()) {
            await this.households.groups.lockForUpdate(groupId);
        }
    }

    private async isOnlyAdminOfAHousehold(userId: string): Promise<boolean> {
        const sources = { memberships: this.households.memberships, users: this.userRepository };
        for (const membership of await this.households.memberships.findByUser(userId)) {
            if (!(await this.households.groups.findById(membership.groupId))) continue;
            const admins = await effectiveHouseholdAdminIds(sources, membership.groupId);
            if (admins.length === 1 && admins[0] === userId) return true;
        }
        return false;
    }
}
