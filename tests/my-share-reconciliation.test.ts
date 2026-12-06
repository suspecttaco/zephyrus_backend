import { test } from "node:test";
import assert from "node:assert/strict";
import { withMyShareWorld } from "./support/my-share-http.js";
import { runStory } from "./support/my-share-story.js";

const SEEDS = [1, 7, 42, 2026, 90210, 123456, 777, 31415];

for (const seed of SEEDS) {
    void test(`R10, R12, R4: la suma de lineas cuadra con /balances y /balance en la historia aleatoria ${String(seed)}`, async () => {
        await withMyShareWorld(async (world) => {
            const trace = await runStory(world, seed, 60);
            assert.ok(trace.steps.some((step) => step.startsWith("expense")));
        });
    });
}

void test("R12: a household debt between two other members leaves no trace in the third member's responses", async () => {
    await withMyShareWorld(async (w) => {
        const secret = "CONCEPTO-SECRETO-N50";
        const debtId = await w.householdDebt(w.beto, w.carla, 4_000, secret);
        await w.collect(w.beto, debtId, 1_000);
        const disputed = await w.householdDebt(w.beto, w.carla, 800, `${secret}-2`);
        const dispute = await w.app.call("POST", `/api/v1/deudas-hogar/${disputed}/disputar`, w.carla, {
            reason: "MOTIVO-SECRETO-DISPUTA",
        });
        assert.equal(dispute.status, 200);

        for (const outsider of [w.ana, w.dora]) {
            const summary = await w.summary(outsider);
            const detail = await w.detail(outsider, "limit=100");
            const text = JSON.stringify([summary.body, detail.body]);
            assert.doesNotMatch(text, /SECRETO|nota privada/);
            assert.ok(!text.includes(debtId) && !text.includes(disputed), "ids de deuda ajena");
            const data = summary.body.data as {
                netInCents: number;
                counterparties: unknown[];
                byOrigin: { lineCount: number }[];
            };
            assert.equal(data.netInCents, 0);
            assert.deepEqual(data.counterparties, []);
            assert.deepEqual(
                data.byOrigin.map((entry) => entry.lineCount),
                [0, 0, 0, 0, 0, 0],
            );
            assert.equal(detail.body.total, 0);
        }

        const own = JSON.stringify([(await w.summary(w.beto)).body, (await w.detail(w.beto, "limit=100")).body]);
        assert.match(own, new RegExp(secret));
        assert.doesNotMatch(own, /MOTIVO-SECRETO|nota privada|disputeReason|notes/);
        const asDebtor = JSON.stringify((await w.detail(w.carla, "limit=100")).body);
        assert.match(asDebtor, new RegExp(secret));
        assert.doesNotMatch(asDebtor, /MOTIVO-SECRETO|nota privada/);
    });
});

void test("R12: a manager sees only their own share, never another member's", async () => {
    await withMyShareWorld(async (w) => {
        await w.householdDebt(w.beto, w.carla, 4_000, "CONCEPTO-DE-BETO");
        const manager = await w.data(w.ana);
        assert.equal(manager.userId, w.ana.user.id);
        assert.equal(manager.netInCents, 0);
        assert.doesNotMatch(JSON.stringify(await w.detail(w.ana)), /CONCEPTO-DE-BETO/);
        assert.equal((await w.detail(w.ana, `counterpartyId=${w.beto.user.id}`)).body.total, 0);
        assert.equal((await w.detail(w.ana, `userId=${w.beto.user.id}`)).status, 400);
    });
});
