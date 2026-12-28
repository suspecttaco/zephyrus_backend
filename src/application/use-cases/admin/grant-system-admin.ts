import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { User } from "../../../domain/entities/user.js";
import { UserRole } from "../../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { Email } from "../../../domain/value-objects/email.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { userRoleSnapshot } from "../../event-snapshots.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface GrantSystemAdminResult {
    outcome: "granted" | "unchanged" | "dry_run";
    userId: string;
    previousRole: UserRole;
    role: UserRole;
}

export function assertGrantable(user: User | null): asserts user is User {
    if (!user || user.isDeleted()) throw new NotFoundError("user not found");
    // Sin esta guarda se ascendería una cuenta que otra persona registró con un correo ajeno.
    if (!user.emailVerifiedAt) throw new BusinessConflictError("the account email is not confirmed");
}

export class GrantSystemAdmin {
    constructor(
        private readonly users: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder,
    ) {}

    execute(input: { email: string; confirm: boolean }): Promise<GrantSystemAdminResult> {
        const email = Email.create(input.email).toString();
        return this.unitOfWork.run(async () => {
            await this.users.lockIdsByRole(UserRole.SYSTEM_ADMIN);
            const found = await this.users.findByEmail(email);
            const user = found ? await this.users.findByIdForUpdate(found.id) : null;
            assertGrantable(user);

            const result = { userId: user.id, previousRole: user.role, role: UserRole.SYSTEM_ADMIN };
            if (user.role === UserRole.SYSTEM_ADMIN) return { ...result, outcome: "unchanged" };
            if (!input.confirm) return { ...result, outcome: "dry_run" };

            const updated = user.withRole(UserRole.SYSTEM_ADMIN);
            await this.users.save(updated);
            // No hay identidad de operador y la bitácora exige un actor: se registra la propia cuenta.
            await this.domainEvents.record({
                type: DomainEventType.USER_ROLE_CHANGED,
                aggregateId: updated.id,
                groupId: null,
                context: { ownerUserId: updated.id, ipAddress: null },
                payload: { previousRole: user.role, role: updated.role, source: "cli" },
                before: userRoleSnapshot(user),
                after: userRoleSnapshot(updated),
            });
            return { ...result, outcome: "granted" };
        });
    }
}
