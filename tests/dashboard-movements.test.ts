import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementType } from "../src/domain/enums.js";
import { withDashboardWorld } from "./support/dashboard-world.js";
import { seedMovement } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

void test("R12: recent movements are the first page of GET /movimientos and the month totals cover every account", async () => {
    await withDashboardWorld(async (w) => {
        const a = await w.debit(w.ana, 0, "A");
        const b = await w.debit(w.ana, 0, "B");
        for (let day = 1; day <= 6; day += 1) {
            await seedMovement(w.repos, {
                accountId: a.id,
                type: day % 2 ? MovementType.EXPENSE : MovementType.INCOME,
                cents: 100 * day,
                date: `2026-12-0${String(day)}T18:00:00.000Z`,
            });
        }
        await seedMovement(w.repos, { accountId: b.id, cents: 50, date: "2026-12-07T18:00:00.000Z" });
        await seedMovement(w.repos, { accountId: b.id, cents: 70, date: "2026-11-20T18:00:00.000Z" });
        await seedMovement(w.repos, {
            accountId: a.id,
            destinationAccountId: b.id,
            type: MovementType.TRANSFER,
            cents: 900,
            date: "2026-12-08T18:00:00.000Z",
        });
        await seedMovement(w.repos, {
            accountId: (await w.debit(w.beto, 0)).id,
            cents: 5,
            date: "2026-12-09T18:00:00.000Z",
        });

        const body = await w.board(w.ana, "recentLimit=3");
        const recent = body.recentMovements as Row[];
        const source = (await w.app.call("GET", "/api/v1/movimientos?limit=3&page=1", w.ana)).body;
        assert.deepEqual(recent, source.data);
        assert.equal(recent.length, 3);
        assert.deepEqual(
            recent.map((m) => m.amountInCents),
            [900, 50, 600],
        );
        assert.deepEqual(body.monthMovements, {
            incomeInCents: 100 * 2 + 400 + 600,
            expenseInCents: 100 + 300 + 500 + 50,
            transferInCents: 900,
            netInCents: 1_200 - 950,
            incomeCount: 3,
            expenseCount: 4,
            transferCount: 1,
        });
        const totals = (
            await w.app.call(
                "GET",
                "/api/v1/movimientos?includeTotals=true&from=2026-12-01T06:00:00.000Z&to=2027-01-01T06:00:00.000Z",
                w.ana,
            )
        ).body.totals;
        assert.deepEqual(body.monthMovements, totals);
        assert.equal((await w.board(w.ana, "recentLimit=1")).recentMovements instanceof Array, true);
        assert.equal(((await w.board(w.ana, "recentLimit=50")).recentMovements as Row[]).length, 9);
    });
});

void test("R12: the month boundary follows the business zone at midnight", async () => {
    await withDashboardWorld(async (w) => {
        const a = await w.debit(w.ana, 0, "A");
        await seedMovement(w.repos, { accountId: a.id, cents: 11, date: "2026-12-01T05:59:59.000Z" });
        await seedMovement(w.repos, { accountId: a.id, cents: 22, date: "2026-12-01T06:00:00.000Z" });
        await seedMovement(w.repos, { accountId: a.id, cents: 33, date: "2027-01-01T05:59:59.000Z" });
        await seedMovement(w.repos, { accountId: a.id, cents: 44, date: "2027-01-01T06:00:00.000Z" });
        const totals = (await w.board(w.ana)).monthMovements as Row;
        assert.deepEqual([totals.expenseInCents, totals.expenseCount], [55, 2]);
    });
});

void test("R12: another user's movements never appear", async () => {
    await withDashboardWorld(async (w) => {
        await seedMovement(w.repos, {
            accountId: (await w.debit(w.beto, 0)).id,
            cents: 5,
            date: "2026-12-09T18:00:00.000Z",
        });
        const body = await w.board(w.ana);
        assert.deepEqual(body.recentMovements, []);
        assert.equal((body.monthMovements as Row).expenseCount, 0);
    });
});
