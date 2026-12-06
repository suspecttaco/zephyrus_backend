import type { ShoppingList, ShoppingListItem } from "../entities/shopping-list.js";
import type { ShoppingListStatus } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type ShoppingListSortField = "id" | "name" | "createdAt";

export interface ShoppingListSearchQuery extends PageQuery, SortQuery<ShoppingListSortField> {
    groupId: string;
    status?: ShoppingListStatus;
}

export type ShoppingListItemSortField = "id" | "name" | "createdAt" | "purchasedAt";

export interface ShoppingListItemSearchQuery extends PageQuery, SortQuery<ShoppingListItemSortField> {
    listId: string;
    purchased?: boolean;
}

export interface ShoppingListSummary {
    itemCount: number;
    purchasedCount: number;
    spentInCents: number;
}

export interface IShoppingListRepository {
    findById(id: string): Promise<ShoppingList | null>;
    findByGroup(groupId: string): Promise<ShoppingList[]>;
    search(query: ShoppingListSearchQuery): Promise<Page<ShoppingList>>;
    save(list: ShoppingList): Promise<void>;
    findItem(itemId: string): Promise<ShoppingListItem | null>;
    searchItems(query: ShoppingListItemSearchQuery): Promise<Page<ShoppingListItem>>;
    saveItem(item: ShoppingListItem): Promise<void>;
    removeItem(itemId: string): Promise<void>;
    summarize(listIds: string[]): Promise<Map<string, ShoppingListSummary>>;
}
