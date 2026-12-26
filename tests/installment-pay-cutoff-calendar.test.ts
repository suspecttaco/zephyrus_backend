import { test } from "node:test";
import assert from "node:assert/strict";
import { PurchaseCycle } from "../src/domain/enums.js";
import { withCutoffHttp } from "./support/cutoff-day-http.js";
import { read } from "./support/own-vs-owed-world.js";

type Row = Record<string, unknown>;

const CASES: [number, PurchaseCycle, string, string[]][] = [
    [29, PurchaseCycle.NEXT, "2027-01-29", ["2027-02-28", "2027-03-29"]],
    [30, PurchaseCycle.NEXT, "2027-01-30", ["2027-02-28", "2027-03-30"]],
    [31, PurchaseCycle.NEXT, "2027-01-31", ["2027-02-28", "2027-03-31", "2027-04-30"]],
    [31, PurchaseCycle.CLOSING, "2027-02-01", ["2027-03-01", "2027-04-01"]],
    [31, PurchaseCycle.NEXT, "2028-01-31", ["2028-02-29", "2028-03-31"]],
    [31, PurchaseCycle.NEXT, "2026-12-31", ["2027-01-31", "2027-02-28"]],
];

for (const [cutOffDay, cycle, boughtOn, openings] of CASES) {
    void test(`R18: corte ${String(cutOffDay)} ${cycle}, compra ${boughtOn}: una mensualidad por apertura`, async () => {
        await withCutoffHttp(`${boughtOn}T18:00:00Z`, async (world) => {
            const card = await world.card(world.ana, { cutOffDay, cycle });
            const purchase = await world.purchase(world.ana, card.id);
            assert.equal(purchase.nextChargeDate, openings[0]);
            for (const [index, opening] of openings.entries()) {
                const iso = `${opening}T18:00:00Z`;
                world.setClock(iso);
                assert.deepEqual(await world.charge(String(purchase.id), index + 2, iso), { charged: 1 }, opening);
            }
            const rows = (await read(world.app, world.ana, `/api/v1/cuentas/${card.id}/movimientos?limit=100`))
                .data as Row[];
            assert.deepEqual(rows.map((row) => String(row.date).slice(0, 10)).sort(), [boughtOn, ...openings]);
        });
    });
}
