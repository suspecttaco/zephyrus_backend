import type { ShoppingList } from "../../../domain/entities/shopping-list.js";
import { Permission } from "../../../domain/permissions.js";
import type { ShoppingListSummary } from "../../../domain/repositories/shopping-list-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeShoppingList } from "./shopping-list-access.js";
import type { ShoppingListAccessRepositories } from "./shopping-list-access.js";

export interface ShoppingListWithSummary {
    list: ShoppingList;
    summary: ShoppingListSummary;
}

export const EMPTY_SUMMARY: ShoppingListSummary = { itemCount: 0, purchasedCount: 0, spentInCents: 0 };

export class GetShoppingList {
    constructor(private readonly access: ShoppingListAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; listId: string }): Promise<ShoppingListWithSummary> {
        const { resource } = await authorizeShoppingList(
            this.access,
            input.context,
            input.listId,
            Permission.RESOURCE_READ,
        );
        const summaries = await this.access.shoppingLists.summarize([resource.list.id]);
        return { list: resource.list, summary: summaries.get(resource.list.id) ?? EMPTY_SUMMARY };
    }
}
