import { test } from "node:test";
import assert from "node:assert/strict";
import { withCutoffHttp } from "./support/cutoff-day-http.js";
import { CUTOFF_NOON } from "./support/cutoff-day-world.js";
import { read } from "./support/own-vs-owed-world.js";

type Row = Record<string, unknown>;

void test("R7 R16: ocho cargos simultaneos dejan una sola mensualidad por ciclo", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        const id = String(purchase.id);
        const opening = "2027-01-18T18:00:00Z";
        world.setClock(opening);
        const results = await Promise.all(Array.from({ length: 8 }, () => world.charge(id, 2, opening)));
        assert.equal(
            results.reduce((sum, result) => sum + result.charged, 0),
            1,
        );
        const rows = (await read(world.app, world.ana, `/api/v1/cuentas/${card.id}/movimientos?limit=100`))
            .data as Row[];
        assert.deepEqual(rows.map((row) => row.description).sort(), [
            "Cargo de mensualidad 1/6: Laptop",
            "Cargo de mensualidad 2/6: Laptop",
        ]);
        const account = await read(world.app, world.ana, `/api/v1/cuentas/${card.id}`);
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [2_000, 4_000]);
    });
});
