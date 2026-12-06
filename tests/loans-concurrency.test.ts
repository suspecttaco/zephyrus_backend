import { test } from "node:test";
import assert from "node:assert/strict";
import type { Reply } from "./support/entities-support.js";
import { rows } from "./support/entities-support.js";
import { withLoanWorld } from "./support/loan-http.js";
import { defineLoanConcurrencyScenarios } from "./contracts/loan-concurrency-contract.js";
import { loanWorld } from "./support/loan-world.js";

const statuses = (replies: Reply[]): number[] => replies.map((reply) => reply.status).sort();

defineLoanConcurrencyScenarios("memoria", async () => ({
    world: await loanWorld(),
    dispose: () => Promise.resolve(),
}));

void test("R7: ocho liquidaciones HTTP simultaneas dan un 200 y siete 409 y el par se revierte una vez", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan({ amountInCents: 10000 })).id);
        const replies = await Promise.all(Array.from({ length: 8 }, () => world.liquidate(world.beto, id)));
        assert.deepEqual(statuses(replies), [200, 409, 409, 409, 409, 409, 409, 409]);
        assert.deepEqual(await world.balance(), []);
        assert.equal((await world.payments(world.beto, id)).body.total, 1);
    });
});

void test("R25: dos abonos HTTP de 100 sobre 100 dan 201 y 409; dos de 40 sobre 100 dan 201 y 201", async () => {
    await withLoanWorld(async (world) => {
        const full = String((await world.loan({ amountInCents: 100 })).id);
        const pair = await Promise.all([world.pay(world.carla, full, 100), world.pay(world.carla, full, 100)]);
        assert.deepEqual(statuses(pair), [201, 409]);
        assert.deepEqual(await world.balance(), []);

        const partial = String((await world.loan({ amountInCents: 100 })).id);
        const both = await Promise.all([world.pay(world.carla, partial, 40), world.pay(world.carla, partial, 40)]);
        assert.deepEqual(statuses(both), [201, 201]);
        assert.equal((await world.get(world.beto, partial)).body.remainingInCents, 20);
        assert.deepEqual(await world.balance(), [
            { debtorId: world.carla.user.id, creditorId: world.beto.user.id, amountInCents: 20 },
        ]);
    });
});

void test("R25: un abono y una liquidacion HTTP simultaneos dejan el prestamo PAID sin revertir de mas", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan({ amountInCents: 100 })).id);
        const replies = await Promise.all([world.pay(world.carla, id, 40), world.liquidate(world.beto, id)]);
        assert.ok(replies.some((reply) => reply.status < 300));
        assert.ok(replies.every((reply) => [200, 201, 409].includes(reply.status)));
        assert.equal((await world.get(world.beto, id)).body.status, "PAID");
        assert.deepEqual(await world.balance(), []);
        const total = rows((await world.payments(world.beto, id)).body).reduce(
            (sum, row) => sum + Number(row.amountInCents),
            0,
        );
        assert.equal(total, 100);
    });
});

void test("R5: diez altas HTTP simultaneas suman exactamente su monto", async () => {
    await withLoanWorld(async (world) => {
        const replies = await Promise.all(
            Array.from({ length: 10 }, () => world.create(world.beto, { amountInCents: 250 })),
        );
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        assert.deepEqual(await world.balance(), [
            { debtorId: world.carla.user.id, creditorId: world.beto.user.id, amountInCents: 2500 },
        ]);
    });
});

void test("R5: un alta y un gasto simultaneos del mismo hogar no pierden ninguna escritura", async () => {
    await withLoanWorld(async (world, app) => {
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
            world.create(world.beto, { amountInCents: 3000 }),
            expense(),
            world.create(world.beto, { amountInCents: 1000 }),
            expense(),
        ]);
        assert.deepEqual(new Set(statuses(replies)), new Set([201]));
        // Cuatro mil de prestamos menos mil de gastos que beto debe a carla.
        assert.deepEqual(await world.balance(), [
            { debtorId: world.carla.user.id, creditorId: world.beto.user.id, amountInCents: 3000 },
        ]);
    });
});
