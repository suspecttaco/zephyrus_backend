import { test } from "node:test";
import assert from "node:assert/strict";
import type { Reply } from "./support/entities-support.js";
import { defineInvestmentConcurrencyScenarios } from "./contracts/investment-concurrency-contract.js";
import { withInvestmentWorld } from "./support/investment-http.js";
import { investmentWorld } from "./support/investment-world.js";

const statuses = (replies: Reply[]): number[] => replies.map((reply) => reply.status).sort();

defineInvestmentConcurrencyScenarios("memoria", async () => ({
    world: await investmentWorld(),
    dispose: () => Promise.resolve(),
}));

void test("R8: diez aportes HTTP simultaneos dan diez 201 y el total exacto", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 5000);
        const replies = await Promise.all(
            Array.from({ length: 10 }, () =>
                world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 }),
            ),
        );
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.equal((await world.get(world.ana, id)).body.investedInCents, 1000);
        assert.equal((await world.contributions(world.ana, id)).body.total, 10);
        assert.equal(await world.balance(world.beto, account.id), 4000);
    });
});

void test("R8: dos aportes HTTP sobre saldo para uno dan 201 y 409", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 100);
        const replies = await Promise.all([
            world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 }),
            world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 }),
        ]);
        assert.deepEqual(statuses(replies), [201, 409]);
        assert.equal(await world.balance(world.beto, account.id), 0);
        assert.equal((await world.get(world.ana, id)).body.investedInCents, 100);
    });
});

void test("R11: diez rendimientos HTTP simultaneos acumulan exactamente", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const replies = await Promise.all(
            Array.from({ length: 10 }, (_, index) =>
                world.registerReturn(world.ana, id, { amountInCents: index % 2 === 0 ? 70 : -30 }),
            ),
        );
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.equal((await world.get(world.ana, id)).body.totalReturnInCents, 5 * 70 - 5 * 30);
    });
});

void test("R4, R8: un aporte y un alta simultaneos del mismo hogar y un gasto del hogar no pierden ninguna escritura", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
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
            world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 }),
            expense(),
            world.create(world.ana, { name: "Otra" }),
            world.contribute(world.beto, id, { accountId: account.id, amountInCents: 200 }),
            expense(),
        ]);
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.equal((await world.get(world.ana, id)).body.investedInCents, 300);
        assert.equal((await world.list(world.ana)).body.total, 2);
    });
});
