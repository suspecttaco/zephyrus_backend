import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { defineShoppingListConcurrencyScenarios } from "../contracts/shopping-list-concurrency-contract.js";
import { ADMIN_ID, MEMBER_ID, around, ctx, shoppingListWorldOn } from "../support/shopping-list-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function postgresWorld(wraps: Parameters<typeof shoppingListWorldOn>[1] = {}) {
    const { repos } = await createPostgresBackend(dataSource);
    return shoppingListWorldOn(repos, wraps);
}

defineShoppingListConcurrencyScenarios("postgres", async () => ({
    world: await postgresWorld(),
    dispose: () => Promise.resolve(),
}));

const count = async (table: string): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${table}`))[0].total);

void test("R10: un fallo tras guardar el item revierte alta y compra en PostgreSQL", async () => {
    let failEvent = false;
    const injected = new Error("falla en el evento");
    const world = await postgresWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) =>
                    failEvent && event.type !== DomainEventType.SHOPPING_LIST_CREATED
                        ? Promise.reject(injected)
                        : target.append(event),
            }),
    });
    const list = await world.create(ctx(ADMIN_ID));
    const item = await world.addItem(ctx(ADMIN_ID), list.id);
    const eventsBefore = await count("eventos_dominio");

    failEvent = true;
    await assert.rejects(world.addItem(ctx(MEMBER_ID), list.id, { name: "otro" }), injected);
    await assert.rejects(world.purchase(ctx(MEMBER_ID), list.id, item.id, 500), injected);
    failEvent = false;

    assert.equal(await count("items_lista_compras"), 1);
    const stored = await world.repos.shoppingListRepository.findItem(item.id);
    assert.ok(stored);
    assert.equal(stored.isPurchased, false);
    assert.equal(stored.purchasedPriceInCents, null);
    assert.equal(await count("eventos_dominio"), eventsBefore);
});

void test("R10: las filas guardadas coinciden con el agregado tras una rafaga mixta de altas y compras en PostgreSQL", async () => {
    const world = await postgresWorld();
    const list = await world.create(ctx(ADMIN_ID));
    const items = await Promise.all(
        Array.from({ length: 6 }, (_, index) => world.addItem(ctx(MEMBER_ID), list.id, { name: `i${String(index)}` })),
    );
    await Promise.allSettled([
        ...items.flatMap((item) => [
            world.purchase(ctx(MEMBER_ID), list.id, item.id, 100),
            world.purchase(ctx(ADMIN_ID), list.id, item.id, 200),
        ]),
        world.addItem(ctx(ADMIN_ID), list.id, { name: "extra" }),
    ]);
    const [row] = await dataSource.query<{ total: string; comprados: string; suma: string }[]>(
        `SELECT COUNT(*) AS total, COUNT(comprado_por) AS comprados, COALESCE(SUM(precio_compra_centavos), 0) AS suma
         FROM items_lista_compras WHERE lista_id = $1`,
        [list.id],
    );
    assert.equal(row.total, "7");
    assert.equal(row.comprados, "6");
    const summary = (await world.repos.shoppingListRepository.summarize([list.id])).get(list.id);
    assert.deepEqual(summary, { itemCount: 7, purchasedCount: 6, spentInCents: Number(row.suma) });
});
