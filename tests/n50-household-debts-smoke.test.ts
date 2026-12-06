import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";

void test("R22: flujo completo de deudas del hogar sobre el servidor real en memoria", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const first = String((await w.debt()).id);
        const second = String(
            (await w.debt(w.beto, w.newExpenseBody({ debtorId: w.dora.user.id, amountInCents: 1_000 }))).id,
        );
        assert.equal((await w.list(w.carla)).body.total, 1);
        assert.equal((await w.list(w.ana)).body.total, 2);
        assert.equal((await w.get(w.ajeno, first)).status, 403);
        assert.equal((await w.get(w.dora, first)).status, 404);
        assert.equal((await w.nets()).get(w.beto.user.id), 4_000);

        assert.equal((await w.dispute(w.carla, first)).status, 200);
        assert.equal((await w.collect(w.beto, first, 100)).status, 409);
        assert.equal((await w.resolve(w.beto, first, "KEEP")).status, 200);
        assert.equal((await w.collect(w.beto, first, 1_000)).status, 201);
        assert.equal((await w.cancel(w.beto, second)).status, 200);
        const settled = await w.collect(w.beto, first, 2_000);
        assert.equal((settled.body.debt as Body).status, "SETTLED");
        assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);

        const summary = (await w.summary(w.beto)).body;
        assert.equal(summary.status, undefined);
        const balance = (await app.call("GET", `/api/v1/reportes/balance?grupo=${w.group.id}&mes=11`, w.ana)).body
            .data as Body;
        assert.equal((balance.household as Body).openDebtsInCents, 0);
        assert.equal((await w.collections(w.beto, first)).body.total, 2);
        assert.equal((await w.notices(w.carla)).length > 0, true);
    });
});
