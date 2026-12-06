import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withMyShareWorld } from "./support/my-share-http.js";

const origins = (summary: Body) =>
    Object.fromEntries((summary.byOrigin as Body[]).map((entry) => [String(entry.origin), Number(entry.netInCents)]));

void test("R1-R7, R10, R12, R14: escenario numerico del diseno sobre el servidor en memoria", async () => {
    await withMyShareWorld(async (w) => {
        const { ana, beto, carla, dora } = w;
        const { list } = await w.designScenario();

        const summary = await w.data(ana);
        assert.equal(summary.netInCents, 4_000);
        assert.equal(summary.owedToMeInCents, 4_000);
        assert.equal(summary.iOweInCents, 0);
        assert.deepEqual(summary.counterparties, [
            { userId: carla.user.id, netInCents: 3_500 },
            { userId: beto.user.id, netInCents: 500 },
        ]);
        assert.deepEqual(origins(summary), {
            EXPENSE: 6_000,
            SHOPPING_LIST: -1_500,
            UTILITY: -1_000,
            HOUSEHOLD_DEBT: 2_000,
            LOAN: -1_000,
            PAYMENT: -500,
        });
        assert.equal(summary.reconciled, true);
        assert.equal((await w.nets(ana)).get(ana.user.id), 4_000);

        const all = await w.lines(ana);
        assert.equal(all.length, 7);
        const bySource = (origin: string) => all.filter((line) => line.origin === origin);
        assert.equal(bySource("SHOPPING_LIST")[0].shoppingListName, "Despensa semanal");
        assert.equal(bySource("SHOPPING_LIST")[0].shoppingListId, list);
        assert.equal(bySource("HOUSEHOLD_DEBT")[0].description, "Concepto N50");
        assert.equal((await w.lines(ana, "origin=PAYMENT")).length, 1);
        assert.equal((await w.lines(ana, `counterpartyId=${beto.user.id}`)).length, 3);

        assert.equal((await w.data(dora)).netInCents, 0);
        assert.deepEqual(await w.lines(dora), []);
    });
});
