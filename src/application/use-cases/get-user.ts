import type { User } from "../../domain/entities/user.js";
import { NotFoundError } from "../../domain/errors.js";
import { Permission, assertPermission } from "../../domain/permissions.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../request-context.js";

export class GetUser {
    constructor(private readonly userRepository: Pick<IUserRepository, "findById">) {}

    async execute(input: { context: AuthenticatedContext; userId: string }): Promise<User> {
        const id = input.userId.toLowerCase();
        const isSelf = id === input.context.ownerUserId;
        // Se autoriza antes de consultar para no revelar a un no administrador si el usuario ajeno existe.
        assertPermission(input.context.role, isSelf ? Permission.USERS_READ_SELF : Permission.USERS_READ_ANY);
        const user = await this.userRepository.findById(id);
        if (!user || user.isDeleted()) throw new NotFoundError("user not found");
        return user;
    }
}
