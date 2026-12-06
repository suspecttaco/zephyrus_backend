import type { User } from "../../../domain/entities/user.js";
import { EmailAlreadyRegisteredError, NotFoundError, UniqueConstraintViolationError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class UpdateUser {
    constructor(
        private readonly users: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        userId: string;
        changes: { name?: string; email?: string };
    }): Promise<User> {
        const id = input.userId.toLowerCase();
        const isSelf = id === input.context.ownerUserId;
        // Se autoriza antes de consultar para no revelar a un no administrador si el usuario ajeno existe.
        assertPermission(input.context.role, isSelf ? Permission.USERS_READ_SELF : Permission.USERS_CHANGE_ROLE);

        return this.unitOfWork.run(async () => {
            const user = isUuid(id) ? await this.users.findById(id) : null;
            if (!user) throw new NotFoundError("user not found");

            const updated = user.withProfile(input.changes);
            const holder = await this.users.findByEmail(updated.email.toString());
            if (holder && holder.id !== user.id) throw new EmailAlreadyRegisteredError("email already registered");
            try {
                await this.users.save(updated);
            } catch (error) {
                if (error instanceof UniqueConstraintViolationError) {
                    throw new EmailAlreadyRegisteredError("email already registered");
                }
                throw error;
            }
            return updated;
        });
    }
}
