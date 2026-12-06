import { ShoppingList, ShoppingListItem } from "../../domain/entities/shopping-list.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IShoppingListRepository,
    ShoppingListItemSearchQuery,
    ShoppingListItemSortField,
    ShoppingListSearchQuery,
    ShoppingListSortField,
    ShoppingListSummary,
} from "../../domain/repositories/shopping-list-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const LIST_SORT_KEYS: Readonly<Record<ShoppingListSortField, (list: ShoppingList) => string | number>> = {
    id: (list) => list.id,
    name: (list) => list.name,
    createdAt: (list) => list.createdAt.getTime(),
};

// Los ítems sin compra van al final en ascendente, como NULLS LAST de PostgreSQL.
const ITEM_SORT_KEYS: Readonly<Record<ShoppingListItemSortField, (item: ShoppingListItem) => string | number>> = {
    id: (item) => item.id,
    name: (item) => item.name,
    createdAt: (item) => item.createdAt.getTime(),
    purchasedAt: (item) => item.purchasedAt?.getTime() ?? Number.POSITIVE_INFINITY,
};

// Las entidades son mutables: se guarda y se entrega una copia para que el rollback restaure el estado previo.
const copyList = (list: ShoppingList): ShoppingList => ShoppingList.restore(list.toProps());
const copyItem = (item: ShoppingListItem): ShoppingListItem => ShoppingListItem.restore(item.toProps());

export class InMemoryShoppingListRepository implements IShoppingListRepository, SnapshotCapable {
    private readonly lists = new MemoryStore<ShoppingList>();
    private readonly items = new MemoryStore<ShoppingListItem>();

    findById(id: string): Promise<ShoppingList | null> {
        const list = this.lists.get(id.toLowerCase());
        return Promise.resolve(list ? copyList(list) : null);
    }

    findByGroup(groupId: string): Promise<ShoppingList[]> {
        const wanted = groupId.toLowerCase();
        return Promise.resolve(
            this.lists
                .values()
                .filter((list) => list.groupId === wanted)
                .map(copyList),
        );
    }

    search(query: ShoppingListSearchQuery): Promise<Page<ShoppingList>> {
        const wanted = query.groupId.toLowerCase();
        const matching = this.lists.values().filter((list) => {
            if (list.groupId !== wanted) return false;
            return query.status === undefined || list.currentStatus === query.status;
        });
        const sorted = sortedBy(matching, LIST_SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "desc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map(copyList), total: page.total });
    }

    save(list: ShoppingList): Promise<void> {
        this.lists.set(list.id, copyList(list));
        return Promise.resolve();
    }

    findItem(itemId: string): Promise<ShoppingListItem | null> {
        const item = this.items.get(itemId.toLowerCase());
        return Promise.resolve(item ? copyItem(item) : null);
    }

    searchItems(query: ShoppingListItemSearchQuery): Promise<Page<ShoppingListItem>> {
        const wanted = query.listId.toLowerCase();
        const matching = this.items.values().filter((item) => {
            if (item.listId !== wanted) return false;
            return query.purchased === undefined || item.isPurchased === query.purchased;
        });
        const sorted = sortedBy(matching, ITEM_SORT_KEYS[query.sortBy ?? "createdAt"], query.order ?? "asc");
        const page = paginate(sorted, query);
        return Promise.resolve({ items: page.items.map(copyItem), total: page.total });
    }

    saveItem(item: ShoppingListItem): Promise<void> {
        this.items.set(item.id, copyItem(item));
        return Promise.resolve();
    }

    removeItem(itemId: string): Promise<void> {
        this.items.remove(itemId.toLowerCase());
        return Promise.resolve();
    }

    summarize(listIds: string[]): Promise<Map<string, ShoppingListSummary>> {
        const wanted = new Set(listIds.map((id) => id.toLowerCase()));
        const summaries = new Map<string, ShoppingListSummary>();
        for (const id of wanted) summaries.set(id, { itemCount: 0, purchasedCount: 0, spentInCents: 0 });
        for (const item of this.items.values()) {
            const summary = summaries.get(item.listId);
            if (!summary) continue;
            summary.itemCount += 1;
            if (item.isPurchased) {
                summary.purchasedCount += 1;
                summary.spentInCents += item.purchasedPriceInCents ?? 0;
            }
        }
        return Promise.resolve(summaries);
    }

    snapshot(): void {
        this.lists.snapshot();
        this.items.snapshot();
    }

    rollback(): void {
        this.lists.rollback();
        this.items.rollback();
    }
}
