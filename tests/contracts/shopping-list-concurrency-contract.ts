import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { BusinessConflictError, ShoppingListItemAlreadyPurchasedError } from "../../src/domain/errors.js";
import { ADMIN_ID, MEMBER2_ID, MEMBER_ID, ctx } from "../support/shopping-list-world.js";
import type { ShoppingListWorld } from "../support/shopping-list-world.js";

export interface ShoppingListConcurrencyBackend {
    world: ShoppingListWorld;
    dispose(): Promise<void>;
}

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// Los escenarios solo afirman invariantes que no dependen del orden de llegada.
export function defineShoppingListConcurrencyScenarios(
    label: string,
    start: () => Promise<ShoppingListConcurrencyBackend>,
): void {
    void describe(`shopping list concurrency: ${label}`, () => {
        async function withWorld(body: (world: ShoppingListWorld) => Promise<void>): Promise<void> {
            const backend = await start();
            try {
                await body(backend.world);
            } finally {
                await backend.dispose();
            }
        }

        const summaryOf = async (world: ShoppingListWorld, listId: string) =>
            (await world.repos.shoppingListRepository.summarize([listId])).get(listId);

        void test("R10: diez altas de item simultaneas producen diez items exactos", () =>
            withWorld(async (world) => {
                const list = await world.create(ctx(ADMIN_ID));
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        world.addItem(ctx(index % 2 === 0 ? MEMBER_ID : MEMBER2_ID), list.id, {
                            name: `item ${String(index)}`,
                        }),
                    ),
                );
                assert.equal(fulfilled(results).length, 10);
                assert.deepEqual(await summaryOf(world, list.id), {
                    itemCount: 10,
                    purchasedCount: 0,
                    spentInCents: 0,
                });
                const page = await world.listItems.execute({
                    context: ctx(ADMIN_ID),
                    listId: list.id,
                    query: { page: 1, limit: 100 },
                });
                assert.equal(page.total, 10);
                assert.equal(new Set(page.items.map((item) => item.id)).size, 10);
            }));

        void test("R10: dos compras simultaneas del mismo item dan un exito y un 409 con el precio del ganador", () =>
            withWorld(async (world) => {
                const list = await world.create(ctx(ADMIN_ID));
                const item = await world.addItem(ctx(ADMIN_ID), list.id);
                const results = await Promise.allSettled([
                    world.purchase(ctx(MEMBER_ID), list.id, item.id, 111),
                    world.purchase(ctx(MEMBER2_ID), list.id, item.id, 222),
                ]);
                const [winner] = fulfilled(results);
                assert.equal(fulfilled(results).length, 1);
                const failures = rejected(results);
                assert.equal(failures.length, 1);
                assert.ok(failures[0] instanceof ShoppingListItemAlreadyPurchasedError);
                assert.ok(failures[0] instanceof BusinessConflictError);
                const stored = await world.repos.shoppingListRepository.findItem(item.id);
                assert.ok(stored);
                assert.equal(stored.purchasedPriceInCents, winner.purchasedPriceInCents);
                assert.equal(stored.purchasedByUserId, winner.purchasedByUserId);
                assert.deepEqual(await summaryOf(world, list.id), {
                    itemCount: 1,
                    purchasedCount: 1,
                    spentInCents: winner.purchasedPriceInCents ?? Number.NaN,
                });
            }));

        void test("R10: compras simultaneas de items distintos suman exactamente el gasto", () =>
            withWorld(async (world) => {
                const list = await world.create(ctx(ADMIN_ID));
                const items = [];
                for (let index = 0; index < 8; index += 1) {
                    items.push(await world.addItem(ctx(ADMIN_ID), list.id, { name: `item ${String(index)}` }));
                }
                const results = await Promise.allSettled(
                    items.map((item, index) => world.purchase(ctx(MEMBER_ID), list.id, item.id, (index + 1) * 100)),
                );
                assert.equal(fulfilled(results).length, 8);
                assert.deepEqual(await summaryOf(world, list.id), {
                    itemCount: 8,
                    purchasedCount: 8,
                    spentInCents: 3600,
                });
            }));

        void test("R4, R10: el alta de una lista y el alta de items del mismo hogar no pierden ninguna escritura", () =>
            withWorld(async (world) => {
                const list = await world.create(ctx(ADMIN_ID));
                const results = await Promise.allSettled([
                    world.create(ctx(MEMBER_ID), { name: "Otra" }),
                    world.addItem(ctx(MEMBER_ID), list.id, { name: "a" }),
                    world.create(ctx(MEMBER2_ID), { name: "Tercera" }),
                    world.addItem(ctx(MEMBER2_ID), list.id, { name: "b" }),
                ]);
                assert.equal(fulfilled<unknown>(results).length, 4);
                assert.equal((await summaryOf(world, list.id))?.itemCount, 2);
                const lists = await world.list.execute({
                    context: ctx(ADMIN_ID),
                    groupId: list.groupId,
                    query: { page: 1, limit: 100 },
                });
                assert.equal(lists.total, 3);
            }));
    });
}
