import { test } from "node:test";
import assert from "node:assert/strict";
import type { Reply } from "./support/entities-support.js";
import { defineShoppingListConcurrencyScenarios } from "./contracts/shopping-list-concurrency-contract.js";
import { withShoppingListWorld } from "./support/shopping-list-http.js";
import { shoppingListWorld } from "./support/shopping-list-world.js";

const statuses = (replies: Reply[]): number[] => replies.map((reply) => reply.status).sort();

defineShoppingListConcurrencyScenarios("memoria", async () => ({
    world: await shoppingListWorld(),
    dispose: () => Promise.resolve(),
}));

void test("R10: diez altas de item HTTP simultaneas dan diez 201 y itemCount exacto", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const replies = await Promise.all(
            Array.from({ length: 10 }, (_, index) =>
                world.addItem(index % 2 === 0 ? world.beto : world.carla, id, { name: `item ${String(index)}` }),
            ),
        );
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.equal((await world.get(world.ana, id)).body.itemCount, 10);
        assert.equal((await world.items(world.ana, id)).body.total, 10);
    });
});

void test("R10: dos compras HTTP simultaneas del mismo item dan 200 y 409 con el precio del ganador", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const replies = await Promise.all([
            world.purchase(world.beto, id, item, { priceInCents: 111 }),
            world.purchase(world.carla, id, item, { priceInCents: 222 }),
        ]);
        assert.deepEqual(statuses(replies), [200, 409]);
        const winner = replies.find((reply) => reply.status === 200);
        assert.ok(winner);
        const detail = await world.get(world.ana, id);
        assert.equal(detail.body.spentInCents, winner.body.purchasedPriceInCents);
        assert.equal(detail.body.purchasedCount, 1);
    });
});

void test("R10: compras HTTP de items distintos simultaneas suman spentInCents exacto", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const ids: string[] = [];
        for (let index = 0; index < 6; index += 1)
            ids.push(String((await world.item(id, { name: `i${String(index)}` })).id));
        const replies = await Promise.all(
            ids.map((item, index) => world.purchase(world.beto, id, item, { priceInCents: (index + 1) * 50 })),
        );
        assert.deepEqual(new Set(statuses(replies)), new Set([200]));
        const detail = await world.get(world.ana, id);
        assert.deepEqual([detail.body.purchasedCount, detail.body.spentInCents], [6, 1050]);
    });
});

void test("R4, R10: un alta de lista, altas de item y un gasto del hogar simultaneos no pierden ninguna escritura", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const categoryId = await app.firstCategoryId();
        const expense = () =>
            app.call("POST", "/api/v1/gastos", world.carla, {
                groupId: world.group.id,
                categoryId,
                description: "Super",
                amountInCents: 1000,
                split: [
                    { userId: world.carla.user.id, amountInCents: 500 },
                    { userId: world.beto.user.id, amountInCents: 500 },
                ],
            });
        const replies = await Promise.all([
            world.addItem(world.beto, id, { name: "a" }),
            expense(),
            world.create(world.ana, { name: "Otra" }),
            world.addItem(world.beto, id, { name: "b" }),
            expense(),
        ]);
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.equal((await world.get(world.ana, id)).body.itemCount, 2);
        assert.equal((await world.list(world.ana)).body.total, 2);
    });
});
