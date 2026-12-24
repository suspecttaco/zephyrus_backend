import type { User } from "../../domain/entities/user.js";
import { UserRole } from "../../domain/enums.js";
import { BusinessConflictError, NotFoundError, UnauthenticatedError } from "../../domain/errors.js";
import { Permission, assertPermission } from "../../domain/permissions.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { userRoleSnapshot } from "../event-snapshots.js";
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
            const adminIds = await this.userRepository.lockIdsByRole(UserRole.HOUSEHOLD_ADMIN);

            const actor = await this.userRepository.findById(input.context.ownerUserId);
            if (!actor) throw new UnauthenticatedError("unauthenticated");
            assertPermission(actor.role, Permission.USERS_CHANGE_ROLE);

            const target = await this.userRepository.findByIdForUpdate(input.userId.toLowerCase());
            if (!target || target.isDeleted()) throw new NotFoundError("user not found");

            if (target.id === actor.id) throw new BusinessConflictError("a user cannot change their own role");
            if (target.role === input.role) return { user: target, previousRole: target.role, changed: false };
            if (target.role === UserRole.HOUSEHOLD_ADMIN && adminIds.length <= 1) {
                throw new BusinessConflictError("the last household admin cannot be demoted");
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
}
