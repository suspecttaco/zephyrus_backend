import { Permission, assertPermission } from "../../domain/permissions.js";
import type { IUserRepository, UserListQuery, UserPage } from "../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../request-context.js";

export class ListUsers {
    constructor(private readonly userRepository: Pick<IUserRepository, "list">) {}

    async execute(input: { context: AuthenticatedContext; query: UserListQuery }): Promise<UserPage> {
        assertPermission(input.context.role, Permission.USERS_LIST);
        return this.userRepository.list(input.query);
    }
}
