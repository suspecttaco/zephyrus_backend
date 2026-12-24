import { NotFoundError, UnprocessableEntityError } from "../../domain/errors.js";
import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";

// Un hogar o un gasto citado en el cuerpo y que ya no existe es un error semántico (422), no un 404 de la ruta.
export async function asReference<T>(operation: Promise<T>): Promise<T> {
    try {
        return await operation;
    } catch (error) {
        if (error instanceof NotFoundError) throw new UnprocessableEntityError("referenced entity does not exist");
        throw error;
    }
}

// Una cuenta eliminada responde como quien no pertenece.
export async function requireMembers(
    memberships: Pick<IGroupMembershipRepository, "findActive">,
    groupId: string,
    userIds: readonly string[],
): Promise<void> {
    for (const userId of new Set(userIds)) {
        if (!(await memberships.findActive(groupId, userId))) {
            throw new UnprocessableEntityError("user does not belong to the group");
        }
    }
}

// Incluye cuentas eliminadas: solo para cerrar lo que ya estaba abierto con ellas.
export async function requireMemberships(
    memberships: Pick<IGroupMembershipRepository, "find">,
    groupId: string,
    userIds: readonly string[],
): Promise<void> {
    for (const userId of new Set(userIds)) {
        if (!(await memberships.find(groupId, userId))) {
            throw new UnprocessableEntityError("user does not belong to the group");
        }
    }
}
