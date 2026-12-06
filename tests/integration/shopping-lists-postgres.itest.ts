import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { ShoppingList, ShoppingListItem } from "../../src/domain/entities/shopping-list.js";
import { ForeignKeyViolationError, PersistenceError } from "../../src/domain/errors.js";
import { toShoppingListItemRow, toShoppingListRow } from "../../src/infrastructure/postgres/row-mappers.js";
import { shoppingListItemSchema, shoppingListSchema } from "../../src/infrastructure/postgres/schemas/index.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { defineShoppingListRepositoryContract } from "../contracts/shopping-list-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineShoppingListRepositoryContract("postgres", () => createPostgresBackend(dataSource));

function listRow(overrides: Record<string, unknown> = {}) {
    const list = ShoppingList.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        name: "Super",
        createdBy: DEMO_USER_ID,
    });
    return { ...toShoppingListRow(list), ...overrides };
}

function itemRow(listId: string, overrides: Record<string, unknown> = {}) {
    const item = ShoppingListItem.create({
        id: randomUUID(),
        listId,
        groupId: DEMO_GROUP_ID,
        name: "Leche",
        addedBy: DEMO_USER_ID,
    });
    return { ...toShoppingListItemRow(item), ...overrides };
}

async function rejectionOf(operation: () => Promise<unknown>): Promise<unknown> {
    try {
        await operation();
    } catch (error) {
        return translatePersistenceError(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
}

async function constraintOf(operation: () => Promise<unknown>): Promise<string | null> {
    const error = await rejectionOf(operation);
    assert.ok(error instanceof PersistenceError);
    return (error.cause as { constraint: string | null }).constraint;
}

async function withList(): Promise<string> {
    await createPostgresBackend(dataSource);
    const row = listRow();
    await dataSource.getRepository(shoppingListSchema).insert(row);
    return row.id;
}

void test("R12: CHECK de nombre y estado rechazan listas invalidas y las claves foraneas se traducen", async () => {
    await createPostgresBackend(dataSource);
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(shoppingListSchema).insert(listRow(overrides));
    const cases: [string, Record<string, unknown>][] = [
        ["ck_listas_compras_nombre", { nombre: "   " }],
        ["ck_listas_compras_nombre", { nombre: "x".repeat(121) }],
        ["ck_listas_compras_estado", { estado: "ACTIVE" }],
    ];
    for (const [constraint, overrides] of cases) {
        assert.equal(await constraintOf(insert(overrides)), constraint, JSON.stringify(overrides));
    }
    for (const overrides of [{ grupo_id: randomUUID() }, { creado_por: randomUUID() }]) {
        assert.ok((await rejectionOf(insert(overrides))) instanceof ForeignKeyViolationError);
    }
    await insert({ estado: "CANCELLED" })();
    assert.equal(await dataSource.getRepository(shoppingListSchema).count(), 1);
});

void test("R12: CHECK del item rechazan nombre, cantidad, precios y compra a medias", async () => {
    const listId = await withList();
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(shoppingListItemSchema).insert(itemRow(listId, overrides));
    const buyer = { comprado_por: OTHER_USER_ID, precio_compra_centavos: 100, comprado_en: new Date() };
    const cases: [string, Record<string, unknown>][] = [
        ["ck_items_lista_compras_nombre", { nombre: " " }],
        ["ck_items_lista_compras_nombre", { nombre: "x".repeat(121) }],
        ["ck_items_lista_compras_cantidad", { cantidad: 0 }],
        ["ck_items_lista_compras_cantidad", { cantidad: 10000 }],
        ["ck_items_lista_compras_precio_estimado", { precio_estimado_centavos: 0 }],
        ["ck_items_lista_compras_precio_compra", { ...buyer, precio_compra_centavos: 0 }],
        ["ck_items_lista_compras_compra", { comprado_por: OTHER_USER_ID }],
        ["ck_items_lista_compras_compra", { precio_compra_centavos: 100 }],
        ["ck_items_lista_compras_compra", { comprado_en: new Date() }],
        ["ck_items_lista_compras_compra", { comprado_por: OTHER_USER_ID, precio_compra_centavos: 100 }],
    ];
    for (const [constraint, overrides] of cases) {
        assert.equal(await constraintOf(insert(overrides)), constraint, JSON.stringify(overrides));
    }
    await insert({ cantidad: 9999, precio_estimado_centavos: 1 })();
    await insert(buyer)();
    assert.equal(await dataSource.getRepository(shoppingListItemSchema).count(), 2);
});

void test("R12: el item rechaza lista, hogar, agregador y comprador inexistentes con ForeignKeyViolationError", async () => {
    const listId = await withList();
    const insert = (overrides: Record<string, unknown>) => () =>
        dataSource.getRepository(shoppingListItemSchema).insert(itemRow(listId, overrides));
    const buyer = { comprado_por: OTHER_USER_ID, precio_compra_centavos: 100, comprado_en: new Date() };
    for (const overrides of [
        { lista_id: randomUUID() },
        { grupo_id: randomUUID() },
        { agregado_por: randomUUID() },
        { ...buyer, comprado_por: randomUUID() },
    ]) {
        assert.ok(
            (await rejectionOf(insert(overrides))) instanceof ForeignKeyViolationError,
            JSON.stringify(overrides),
        );
    }
});

void test("R12: hogar, usuario o lista con registros no pueden borrarse (RESTRICT)", async () => {
    const listId = await withList();
    const item = itemRow(listId);
    await dataSource.getRepository(shoppingListItemSchema).insert(item);
    const targets: [string, string][] = [
        [`DELETE FROM grupos_hogar WHERE id = $1`, DEMO_GROUP_ID],
        [`DELETE FROM users WHERE id = $1`, DEMO_USER_ID],
        [`DELETE FROM listas_compras WHERE id = $1`, listId],
    ];
    for (const [sql, target] of targets) {
        assert.ok((await rejectionOf(() => dataSource.query(sql, [target]))) instanceof ForeignKeyViolationError, sql);
    }
});
