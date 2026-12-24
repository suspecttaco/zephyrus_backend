import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { AccountErasure } from "../../account-erasure.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class DeleteUser {
    constructor(private readonly erasure: AccountErasure) {}

    async execute(input: { context: AuthenticatedContext; userId: string }): Promise<void> {
        assertPermission(input.context.role, Permission.USERS_CHANGE_ROLE);
        const id = input.userId.toLowerCase();
        if (!isUuid(id)) throw new NotFoundError("user not found");
        if (id === input.context.ownerUserId) throw new BusinessConflictError("a user cannot delete themselves");
        await this.erasure.erase({ userId: id, actorId: input.context.ownerUserId });
    }
}
