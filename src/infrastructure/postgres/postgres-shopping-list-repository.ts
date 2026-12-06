import type { ShoppingList, ShoppingListItem } from "../../domain/entities/shopping-list.js";
import { PersistenceError } from "../../domain/errors.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IShoppingListRepository,
    ShoppingListItemSearchQuery,
    ShoppingListItemSortField,
    ShoppingListSearchQuery,
    ShoppingListSortField,
    ShoppingListSummary,
} from "../../domain/repositories/shopping-list-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toShoppingList, toShoppingListItem, toShoppingListItemRow, toShoppingListRow } from "./row-mappers.js";
import { shoppingListItemSchema, shoppingListSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const LIST_SORT_COLUMNS: Readonly<Record<ShoppingListSortField, string>> = {
    id: "l.id",
    name: "l.nombre",
    createdAt: "l.creado_en",
};

const ITEM_SORT_COLUMNS: Readonly<Record<ShoppingListItemSortField, string>> = {
    id: "i.id",
    name: "i.nombre",
    createdAt: "i.creado_en",
    purchasedAt: "i.comprado_en",
};

interface SummaryRow {
    lista_id: string;
    total: string;
    comprados: string;
    gastado: string;
}

function safeNumber(raw: string): number {
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new PersistenceError("stored shopping list total is out of range");
    return value;
}

export class PostgresShoppingListRepository extends PostgresRepository implements IShoppingListRepository {
    findById(id: string): Promise<ShoppingList | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(shoppingListSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toShoppingList(row) : null;
        });
    }

    findByGroup(groupId: string): Promise<ShoppingList[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(shoppingListSchema)
                .createQueryBuilder("l")
                .where("l.grupo_id = :groupId", { groupId })
                .orderBy("l.seq", "ASC")
                .getMany();
            return rows.map(toShoppingList);
        });
    }

    search(query: ShoppingListSearchQuery): Promise<Page<ShoppingList>> {
        if (!isUuid(query.groupId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(shoppingListSchema)
                .createQueryBuilder("l")
                .where("l.grupo_id = :groupId", { groupId: query.groupId });
            if (query.status !== undefined) builder.andWhere("l.estado = :status", { status: query.status });
            applyOrder(builder, LIST_SORT_COLUMNS[query.sortBy ?? "createdAt"], "l.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toShoppingList);
        });
    }

    // Nombre, hogar y autor son inmutables: solo el estado y su fecha se reescriben.
    save(list: ShoppingList): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(shoppingListSchema)
                .values(toShoppingListRow(list))
                .orUpdate(["estado", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    findItem(itemId: string): Promise<ShoppingListItem | null> {
        if (!isUuid(itemId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(shoppingListItemSchema)
                .findOne({ where: { id: itemId.toLowerCase() } });
            return row ? toShoppingListItem(row) : null;
        });
    }

    searchItems(query: ShoppingListItemSearchQuery): Promise<Page<ShoppingListItem>> {
        if (!isUuid(query.listId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(shoppingListItemSchema)
                .createQueryBuilder("i")
                .where("i.lista_id = :listId", { listId: query.listId });
            if (query.purchased !== undefined) {
                builder.andWhere(query.purchased ? "i.comprado_por IS NOT NULL" : "i.comprado_por IS NULL");
            }
            applyOrder(builder, ITEM_SORT_COLUMNS[query.sortBy ?? "createdAt"], "i.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toShoppingListItem);
        });
    }

    // Solo los datos de compra y la fecha de actualización cambian tras el alta.
    saveItem(item: ShoppingListItem): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(shoppingListItemSchema)
                .values(toShoppingListItemRow(item))
                .orUpdate(["comprado_por", "precio_compra_centavos", "comprado_en", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    removeItem(itemId: string): Promise<void> {
        if (!isUuid(itemId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(shoppingListItemSchema).delete({ id: itemId.toLowerCase() });
        });
    }

    summarize(listIds: string[]): Promise<Map<string, ShoppingListSummary>> {
        const ids = listIds.filter(isUuid).map((id) => id.toLowerCase());
        const summaries = new Map<string, ShoppingListSummary>();
        for (const id of ids) summaries.set(id, { itemCount: 0, purchasedCount: 0, spentInCents: 0 });
        if (ids.length === 0) return Promise.resolve(summaries);
        return this.guard(async () => {
            const rows = await this.manager
                .createQueryBuilder()
                .select("i.lista_id", "lista_id")
                .addSelect("COUNT(*)", "total")
                .addSelect("COUNT(i.comprado_por)", "comprados")
                .addSelect("COALESCE(SUM(i.precio_compra_centavos), 0)", "gastado")
                .from(shoppingListItemSchema, "i")
                .where("i.lista_id IN (:...ids)", { ids })
                .groupBy("i.lista_id")
                .getRawMany<SummaryRow>();
            for (const row of rows) {
                summaries.set(row.lista_id, {
                    itemCount: safeNumber(row.total),
                    purchasedCount: safeNumber(row.comprados),
                    spentInCents: safeNumber(row.gastado),
                });
            }
            return summaries;
        });
    }
}
