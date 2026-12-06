import type { ShoppingListItem } from "../../../domain/entities/shopping-list.js";
import { Permission } from "../../../domain/permissions.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { ShoppingListItemSortField } from "../../../domain/repositories/shopping-list-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeShoppingList } from "./shopping-list-access.js";
import type { ShoppingListAccessRepositories } from "./shopping-list-access.js";

export class ListShoppingListItems {
    constructor(private readonly access: ShoppingListAccessRepositories) {}

    async execute(input: {
        context: AuthenticatedContext;
        listId: string;
        purchased?: boolean;
        query: PageQuery & SortQuery<ShoppingListItemSortField>;
    }): Promise<Page<ShoppingListItem>> {
        const { resource } = await authorizeShoppingList(
            this.access,
            input.context,
            input.listId,
            Permission.RESOURCE_READ,
        );
        return this.access.shoppingLists.searchItems({
            ...input.query,
            listId: resource.list.id,
            purchased: input.purchased,
        });
    }
}
