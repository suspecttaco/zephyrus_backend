import { ExpenseRejectedError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";

// Un solo mensaje para lista inexistente, mal formada o de otro hogar: no revela listas ajenas.
// Sin repositorio (dobles que no conocen las listas) no se puede verificar el vínculo, así que se rechaza.
export async function resolveShoppingListId(
    shoppingLists: Pick<IShoppingListRepository, "findById"> | undefined,
    groupId: string,
    raw: string | null | undefined,
): Promise<string | null | undefined> {
    if (raw === undefined || raw === null) return raw;
    const id = raw.toLowerCase();
    const list = shoppingLists !== undefined && isUuid(id) ? await shoppingLists.findById(id) : null;
    if (list?.groupId !== groupId) {
        throw new ExpenseRejectedError("unknown_shopping_list", "shoppingListId", "the shopping list does not exist");
    }
    return id;
}
