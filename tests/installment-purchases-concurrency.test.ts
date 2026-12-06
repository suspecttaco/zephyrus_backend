import { test } from "node:test";
import assert from "node:assert/strict";
import { defineInstallmentConcurrencyScenarios } from "./contracts/installment-purchase-concurrency-contract.js";
import type { Reply } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { installmentWorld } from "./support/installment-world.js";

const statuses = (replies: Reply[]): number[] => replies.map((reply) => reply.status).sort();

defineInstallmentConcurrencyScenarios("memoria", async () => ({
    world: await installmentWorld(),
    dispose: () => Promise.resolve(),
}));

void test("R10: N pagos HTTP simultaneos de una compra dan un 200 y N-1 409 con el estado exacto", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const purchase = await world.seedPurchase(card.id, 5);
        const replies = await Promise.all(Array.from({ length: 5 }, () => world.pay(world.ana, purchase.id, {})));
        assert.deepEqual(statuses(replies), [200, 409, 409, 409, 409]);
        const detail = (await world.get(world.ana, purchase.id)).body;
        assert.deepEqual([detail.paidInstallments, detail.active, detail.remainingDebtInCents], [1, true, 4_000]);
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_000, 4_000]);
        assert.equal((await world.movements(world.ana, card.id)).length, 1);
    });
});

void test("R13: adelantos HTTP por monto simultaneos que no caben juntos dan un 200 y el resto 409 con el estado exacto", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String(
            (
                await world.purchase(card.id, {
                    totalAmountInCents: 3_000,
                    totalInstallments: 10,
                    monthlyPaymentInCents: 300,
                })
            ).id,
        );
        const replies = await Promise.all(
            Array.from({ length: 4 }, () => world.advance(world.ana, id, { amountInCents: 1_500 })),
        );
        assert.deepEqual(statuses(replies), [200, 409, 409, 409]);
        const detail = (await world.get(world.ana, id)).body;
        assert.deepEqual(
            [detail.advancedInstallments, detail.partialPaidInCents, detail.remainingDebtInCents],
            [5, 0, 1_500],
        );
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_500, 1_500]);
        assert.equal((await world.movements(world.ana, card.id)).length, 1);
    });
});

void test("R10: pagar y cancelar HTTP a la vez dejan saldo cero, sin reserva y la cancelacion siempre gana el estado final", async () => {
    await withInstallmentWorld(async (world) => {
        for (let round = 0; round < 5; round += 1) {
            const card = await world.card();
            const seeded = await world.seedPurchase(card.id);
            const [paid, cancelled] = await Promise.all([
                world.pay(world.ana, seeded.id, {}),
                world.cancel(world.ana, seeded.id, {}),
            ]);
            assert.ok([200, 409].includes(paid.status));
            assert.equal(cancelled.status, 200);
            const account = (await world.account(world.ana, card.id)).body;
            assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [0, 0]);
            assert.equal((await world.movements(world.ana, card.id)).length, paid.status === 200 ? 2 : 0);
        }
    });
});

void test("R4: alta HTTP y borrado de la misma tarjeta a la vez responden solo 201/409 o 422/2xx", async () => {
    await withInstallmentWorld(async (world, app) => {
        for (let round = 0; round < 5; round += 1) {
            const card = await world.card();
            const [created, removed] = await Promise.all([
                world.create(world.ana, card.id),
                app.call("DELETE", `/api/v1/accounts/${card.id}`, world.ana),
            ]);
            if (created.status === 201) assert.equal(removed.status, 409);
            else {
                assert.equal(created.status, 422);
                assert.ok(removed.status >= 200 && removed.status < 300, String(removed.status));
            }
        }
    });
});
