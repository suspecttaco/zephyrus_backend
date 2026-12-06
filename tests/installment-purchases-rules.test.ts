import { test } from "node:test";
import assert from "node:assert/strict";
import type { TransactionalEventSink } from "../src/application/domain-event-recorder.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import type { InstallmentHttpWorld } from "./support/installment-http.js";

const failingSink: TransactionalEventSink = { onRecorded: () => Promise.reject(new Error("sink roto")) };

function quiet<T>(run: () => Promise<T>): Promise<T> {
    const original = console.error;
    console.error = () => undefined;
    return run().finally(() => {
        console.error = original;
    });
}

// Todo lo observable por HTTP y por los repositorios de una tarjeta y su compra.
async function observe(world: InstallmentHttpWorld, accountId: string, purchaseId: string) {
    return {
        account: (await world.account(world.ana, accountId)).body,
        purchase: (await world.get(world.ana, purchaseId)).body,
        movements: await world.movements(world.ana, accountId),
        events: (await world.app.repos.eventRepository.readAfter(0, 100)).length,
    };
}

void test("R7, R11: con el ciclo ya cargado pagar responde 409 y deja todo identico, y adelantar no se rechaza por limite", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card(world.ana, 18_000);
        const seeded = await world.seedPurchase(card.id, 6, 3_000);
        const id = seeded.id;
        assert.equal((await world.pay(world.ana, id, {})).status, 200);
        const before = await observe(world, card.id, id);
        const again = await world.pay(world.ana, id, {});
        assert.equal(again.status, 409);
        assert.equal(errorCode(again), "conflict");
        assert.deepEqual(await observe(world, card.id, id), before);
        assert.equal(before.account.balanceInCents, 3_000);
        assert.equal(before.account.availableCreditInCents, 0);

        const advanced = await world.advance(world.ana, id, { count: 2 });
        assert.equal(advanced.status, 200);
        const after = (await world.account(world.ana, card.id)).body;
        assert.deepEqual(
            [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
            [9_000, 9_000, 0],
        );
    });
});

void test("R6, R7: adelantar remaining + 1 responde 409 y adelantar remaining liquida la compra", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        await world.pay(world.ana, id, {});
        const before = await observe(world, card.id, id);
        assert.equal((await world.advance(world.ana, id, { count: 6 })).status, 409);
        assert.deepEqual(await observe(world, card.id, id), before);
        const settled = await world.advance(world.ana, id, { count: 5 });
        assert.equal(settled.status, 200);
        assert.equal((settled.body.purchase as Body).active, false);
        assert.equal((settled.body.purchase as Body).remainingDebtInCents, 0);
    });
});

void test("R7: compra liquidada o cancelada rechaza pagar y adelantar con 409 sin escribir", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const settled = String((await world.purchase(card.id, { totalAmountInCents: 1_000, totalInstallments: 1 })).id);
        await world.pay(world.ana, settled, {});
        const cancelled = String((await world.purchase(card.id)).id);
        await world.cancel(world.ana, cancelled, {});
        for (const id of [settled, cancelled]) {
            const before = await observe(world, card.id, id);
            assert.equal((await world.pay(world.ana, id, {})).status, 409, id);
            assert.equal((await world.advance(world.ana, id, { count: 1 })).status, 409, id);
            assert.deepEqual(await observe(world, card.id, id), before);
        }
    });
});

void test("R9: cancelar tras pagar y adelantar agrega un reembolso por lo cargado y conserva los movimientos de cargo", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const kept = await world.seedPurchase(card.id, 2, 500);
        const id = String((await world.purchase(card.id)).id);
        await world.pay(world.ana, id, {});
        await world.advance(world.ana, id, { count: 2 });
        await world.pay(world.ana, kept.id, {});
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 3_500);
        const cancelled = await world.cancel(world.ana, id, {});
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.active, false);
        assert.equal(cancelled.body.status, "CANCELLED");
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [500, 500]);
        const movements = await world.movements(world.ana, card.id);
        assert.deepEqual(
            movements.map((movement) => [movement.type, movement.amountInCents]).sort(),
            [
                ["EXPENSE", 1_000],
                ["EXPENSE", 2_000],
                ["EXPENSE", 500],
                ["INCOME", 3_000],
            ].sort(),
        );
        const refund = movements.find((movement) => movement.type === "INCOME");
        assert.equal(refund?.description, "Reembolso: Laptop");
    });
});

void test("R10: si el sink de eventos falla, pagar y adelantar responden 500 y revierten movimiento, cuenta y compra", async () => {
    await withInstallmentWorld(
        async (world) => {
            const card = await world.card();
            const seeded = await world.seedPurchase(card.id);
            const before = await observe(world, card.id, seeded.id);
            const paid = await quiet(() => world.pay(world.ana, seeded.id, {}));
            const advanced = await quiet(() => world.advance(world.ana, seeded.id, { count: 2 }));
            assert.equal(paid.status, 500);
            assert.equal(advanced.status, 500);
            assert.doesNotMatch(JSON.stringify([paid.body, advanced.body]), /sink roto/);
            assert.deepEqual(await observe(world, card.id, seeded.id), before);
        },
        { eventSinks: [failingSink] },
    );
});

void test("R4, R10: si el sink de eventos falla, el alta responde 500 y no deja compra", async () => {
    await withInstallmentWorld(
        async (world) => {
            const card = await world.card();
            const reply = await quiet(() => world.create(world.ana, card.id));
            assert.equal(reply.status, 500);
            assert.equal(rows((await world.list(world.ana, card.id)).body).length, 0);
            assert.deepEqual(await world.app.repos.eventRepository.readAfter(0, 10), []);
        },
        { eventSinks: [failingSink] },
    );
});

void test("R1, R19: el redondeo ceil deja una deuda inicial mayor al total en menos de totalInstallments centavos", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const created = await world.purchase(card.id, {
            totalAmountInCents: 10_000,
            totalInstallments: 3,
            monthlyPaymentInCents: 3_334,
        });
        assert.equal(created.remainingDebtInCents, 10_002);
        assert.equal(created.totalAmountInCents, 10_000);
    });
});
