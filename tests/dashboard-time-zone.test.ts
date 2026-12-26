import { test } from "node:test";
import assert from "node:assert/strict";
import { seedDebit, seedRecurring } from "./support/statement-cycle-world.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";

const TABLERO = "/api/v1/tablero";

void test("N81 R10: today y month del tablero cambian en la medianoche de la zona del solicitante (23:59 y 00:00 de UTC-7 y UTC-6)", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        await world.setZone(world.beto, MEXICO_CITY);
        const read = async (who: typeof world.ana, iso: string) => {
            world.clock.set(iso);
            const reply = await world.app.call("GET", TABLERO, who);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            return [reply.body.today, reply.body.month];
        };
        assert.deepEqual(await read(world.ana, "2027-01-01T06:59:00Z"), ["2026-12-31", "2026-12"]);
        assert.deepEqual(await read(world.ana, "2027-01-01T07:00:00Z"), ["2027-01-01", "2027-01"]);
        assert.deepEqual(await read(world.beto, "2027-01-01T05:59:00Z"), ["2026-12-31", "2026-12"]);
        assert.deepEqual(await read(world.beto, "2027-01-01T06:00:00Z"), ["2027-01-01", "2027-01"]);
    });
});

void test("N81 R10: los movimientos del mes del tablero usan las fronteras del mes en la zona del solicitante", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const debit = await seedDebit(world.repos, world.ana.user.id);
        const fundAccount = await world.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, world.ana, {
            type: "INCOME",
            amountInCents: 100_000,
            description: "Saldo",
            date: "2026-11-15T18:00:00.000Z",
        });
        assert.equal(fundAccount.status, 201);
        const spend = await world.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, world.ana, {
            type: "EXPENSE",
            amountInCents: 2_500,
            description: "Cena",
            date: "2026-12-01T06:30:00.000Z",
        });
        assert.equal(spend.status, 201);
        world.clock.set("2026-12-01T06:45:00Z");
        const board = (await world.app.call("GET", TABLERO, world.ana)).body;
        assert.equal(board.month, "2026-11");
        const totals = board.monthMovements as Body;
        assert.equal(totals.expenseInCents, 2_500);
        assert.equal(totals.expenseCount, 1);
        assert.equal(totals.incomeInCents, 100_000);
        world.clock.set("2026-12-01T07:30:00Z");
        const next = (await world.app.call("GET", TABLERO, world.ana)).body;
        assert.equal(next.month, "2026-12");
        assert.equal((next.monthMovements as Body).expenseCount, 0);
    });
});

void test("N81 R10: los proximos pagos y el vencido siguen el dia civil del solicitante", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const debit = await seedDebit(world.repos, world.ana.user.id);
        const payment = await seedRecurring(world.repos, {
            userId: world.ana.user.id,
            accountId: debit.id,
            payDay: 15,
            startDate: { year: 2026, month: 12, day: 1 },
        });
        const itemAt = async (iso: string) => {
            world.clock.set(iso);
            const reply = await world.app.call("GET", `${TABLERO}?upcomingDays=7`, world.ana);
            const items = ((reply.body.upcoming as Body).items as Body[]).filter((row) => row.sourceId === payment.id);
            return items.map((row) => [row.dueDate, row.overdue, row.daysUntilDue]);
        };
        assert.deepEqual(await itemAt("2026-12-16T06:59:00Z"), [["2026-12-15", false, 0]]);
        assert.deepEqual(await itemAt("2026-12-16T07:00:00Z"), [["2026-12-15", true, -1]]);
    });
});
