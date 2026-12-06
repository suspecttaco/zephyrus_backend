import type { ShoppingList } from "../../../domain/entities/shopping-list.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { Permission } from "../../../domain/permissions.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import { authorizeResource } from "../../guards/authorize-in-group.js";
import type { GroupAccessRepositories } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface ShoppingListAccessRepositories extends GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    shoppingLists: IShoppingListRepository;
}

// Las listas no se borran: el envoltorio solo adapta el recurso a la guardia común.
export function authorizeShoppingList(
    repositories: ShoppingListAccessRepositories,
    context: AuthenticatedContext,
    listId: string,
    permission: Permission,
) {
    return authorizeResource({
        context,
        resourceId: listId,
        find: async (id) => {
            const list = await repositories.shoppingLists.findById(id);
            return list ? { groupId: list.groupId, isDeleted: () => false, list } : null;
        },
        permission: () => permission,
        groups: repositories.groups,
        memberships: repositories.memberships,
    });
}

// La lectura de authorizeShoppingList no bloquea: el estado de la lista que decide es el vigente tras tomar el hogar.
export async function reloadShoppingListLocked(
    repositories: ShoppingListAccessRepositories,
    seen: ShoppingList,
): Promise<ShoppingList> {
    await repositories.groups.lockForUpdate(seen.groupId);
    const current = await repositories.shoppingLists.findById(seen.id);
    if (!current) throw new NotFoundError("resource not found");
    return current;
}
