import { NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";

// Las preferencias ajenas no son legibles para nadie, ni siquiera para el administrador: ajeno, inexistente y mal
// formado dan el mismo 404, y se decide sin consultar ningún repositorio.
export function assertOwnPreferences(context: AuthenticatedContext, userId: string): string {
    assertPermission(context.role, Permission.USERS_READ_SELF);
    const id = userId.toLowerCase();
    if (!isUuid(id) || id !== context.ownerUserId.toLowerCase()) {
        throw new NotFoundError("user preferences not found");
    }
    return id;
}
