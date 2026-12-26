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
            [5, 0, 1_200],
        );
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_800, 1_200]);
        assert.equal((await world.movements(world.ana, card.id)).length, 2);
    });
});

void test("R4: alta HTTP y borrado de la misma tarjeta a la vez responden solo 201/409 o 422/2xx", async () => {
    await withInstallmentWorld(async (world, app) => {
        for (let round = 0; round < 5; round += 1) {
            const card = await world.card();
            const [created, removed] = await Promise.all([
                world.create(world.ana, card.id),
                app.call("DELETE", `/api/v1/cuentas/${card.id}`, world.ana),
            ]);
            if (created.status === 201) assert.equal(removed.status, 409);
            else {
                assert.equal(created.status, 422);
                assert.ok(removed.status >= 200 && removed.status < 300, String(removed.status));
            }
        }
    });
});
