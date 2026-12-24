import type { User } from "../../../domain/entities/user.js";
import type { UserRole } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { RegisterUser } from "../register-user.js";

export class CreateUser {
    constructor(private readonly registerUser: RegisterUser) {}

    execute(input: {
        context: AuthenticatedContext;
        email: string;
        password: string;
        name: string;
        role?: UserRole;
        origin?: RequestOrigin;
    }): Promise<User> {
        assertPermission(input.context.role, Permission.USERS_CHANGE_ROLE);
        return this.registerUser.execute({
            email: input.email,
            password: input.password,
            name: input.name,
            role: input.role,
            origin: input.origin,
        });
    }
}
