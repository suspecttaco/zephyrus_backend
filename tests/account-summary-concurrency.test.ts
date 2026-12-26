import { test } from "node:test";
import assert from "node:assert/strict";
import { defineAccountSummaryConcurrencyScenarios } from "./contracts/account-summary-concurrency-contract.js";
import type { Body, Reply } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { installmentWorld } from "./support/installment-world.js";

defineAccountSummaryConcurrencyScenarios("memoria", async () => ({
    world: await installmentWorld(),
    dispose: () => Promise.resolve(),
}));

const noServerError = (replies: Reply[]) => {
    assert.ok(replies.every((reply) => reply.status < 500));
};

void test("R8: adelantos HTTP simultaneos con lecturas del resumen no producen 5xx y el resumen final es exacto", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const purchase = await world.seedPurchase(card.id, 6, 1_000);
        const path = `/api/v1/cuentas/${card.id}/resumen`;
        const advances = Array.from({ length: 4 }, () => world.advance(world.ana, purchase.id, { count: 1 }));
        const reads = Array.from({ length: 10 }, () => app.call("GET", path, world.ana));
        const replies = await Promise.all([...advances, ...reads]);
        noServerError(replies);
        for (const reply of replies.slice(4)) {
            assert.equal(reply.status, 200);
            const body: Body = reply.body;
            // Las dos lecturas no son atomicas: una respuesta puede sumar una mensualidad de mas, nunca perder deuda.
            assert.ok(Number(body.totalDebtInCents) >= 5_000 && Number(body.totalDebtInCents) <= 7_000);
        }
        const final = (await app.call("GET", path, world.ana)).body;
        assert.deepEqual(
            [final.balanceInCents, final.installmentDebtInCents, final.totalDebtInCents],
            [4_000, 2_000, 6_000],
        );
    });
});
