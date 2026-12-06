import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { seedCard, seedDebit } from "./support/card-payment-support.js";

void test("R14: con cache activo, tras un pago el reporte de balance y el resumen ya muestran el saldo nuevo", async () => {
    await withCachedApp({ redis: true, withOutcomes: true }, async (app) => {
        const world = await reportsHttpWorld(app);
        const card = await seedCard(app.repos, world.ana.user.id, { debtInCents: 40_000 });
        const debit = await seedDebit(app.repos, world.ana.user.id, 100_000);
        const creditUsed = async (): Promise<[unknown, string | null]> => {
            const reply = await world.get("balance", world.ana);
            assert.equal(reply.status, 200);
            return [((reply.body.data as Body).personal as Body).creditUsedInCents, reply.headers.get("x-cache")];
        };
        await creditUsed();
        assert.deepEqual(await creditUsed(), [40_000, "HIT"]);

        const paid = await app.call("POST", `/api/v1/cuentas/${card.id}/pagos`, world.ana, {
            sourceAccountId: debit.id,
            amountInCents: 15_000,
        });
        assert.equal(paid.status, 201, JSON.stringify(paid.body));

        assert.equal((await creditUsed())[0], 25_000);
        const summary = (await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana)).body;
        assert.deepEqual([summary.balanceInCents, summary.availableCreditInCents], [25_000, 975_000]);
        const list = await app.call("GET", `/api/v1/cuentas/${card.id}/pagos`, world.ana);
        assert.equal(list.body.total, 1);
    });
});
