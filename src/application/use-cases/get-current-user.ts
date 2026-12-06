import type { User } from "../../domain/entities/user.js";
import { UnauthenticatedError } from "../../domain/errors.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../request-context.js";

export class GetCurrentUser {
    constructor(private readonly userRepository: Pick<IUserRepository, "findById">) {}

    // Se relee para devolver el rol y los datos vigentes y para cubrir un borrado posterior a authenticate.
    async execute(context: AuthenticatedContext): Promise<User> {
        const user = await this.userRepository.findById(context.ownerUserId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        return user;
    }
}
