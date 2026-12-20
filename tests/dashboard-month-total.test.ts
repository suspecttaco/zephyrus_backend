import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

const monthOf = async (w: DashboardWorld): Promise<Row> => ((await w.board(w.ana)).owes as Row).month as Row;

void test("R6: a statement due inside the month counts its payable, one due in the next month counts zero", async () => {
    await withDashboardWorld(async (w) => {
        await w.card(w.ana, { name: "Este mes", cutOffDay: 5, debtInCents: 70_000 });
        await w.card(w.ana, { name: "Proximo", cutOffDay: 12, debtInCents: 350_000 });
        assert.deepEqual(await monthOf(w), {
            month: "2026-12",
            cardsInCents: 70_000,
            householdsInCents: 0,
            totalInCents: 70_000,
        });
    });
});

void test("R5: a card without payment date or without balance, and the open payment window of the current cutoff", async () => {
    await withDashboardWorld(async (w) => {
        await w.card(w.ana, { name: "Sin fecha", cutOffDay: 15, paymentDueDays: null, debtInCents: 11_000 });
        await w.card(w.ana, { name: "Sin cutoff", cutOffDay: null, debtInCents: 2_000 });
        await w.card(w.ana, { name: "Sin saldo", cutOffDay: 5 });
        assert.equal((await monthOf(w)).cardsInCents, 13_000);
    });
});

void test("R5: the last day of the month counts and the first day of the next month does not", async () => {
    await withDashboardWorld(async (w) => {
        await w.card(w.ana, { name: "Ultimo dia", cutOffDay: 11, debtInCents: 5_000 });
        await w.card(w.ana, { name: "Primer dia", cutOffDay: 12, debtInCents: 7_000 });
        const cards = ((await w.board(w.ana)).owes as Row).cards as Row[];
        assert.deepEqual(
            cards.map((card) => [
                card.name,
                card.currentPaymentDueDate ?? card.nextPaymentDueDate,
                card.dueThisMonthInCents,
            ]),
            [
                ["Ultimo dia", "2026-12-31", 5_000],
                ["Primer dia", "2027-01-01", 0],
            ],
        );
    });
});

void test("R5: across the year change the month follows the business zone and the open window is used", async () => {
    await withDashboardWorld(
        async (w) => {
            await w.card(w.ana, { name: "Enero", cutOffDay: 15, debtInCents: 9_000 });
            const body = await w.board(w.ana);
            assert.equal(body.today, "2027-01-03");
            assert.deepEqual(
                ((body.owes as Row).cards as Row[]).map((card) => card.currentPaymentDueDate),
                ["2027-01-04"],
            );
            assert.equal(((body.owes as Row).month as Row).cardsInCents, 9_000);
        },
        { now: new Date("2027-01-03T18:00:00.000Z") },
    );
    for (const [instant, today, month] of [
        ["2027-01-01T05:59:00.000Z", "2026-12-31", "2026-12"],
        ["2027-01-01T06:00:00.000Z", "2027-01-01", "2027-01"],
    ] as const) {
        await withDashboardWorld(
            async (w) => {
                const body = await w.board(w.ana);
                assert.deepEqual([body.today, body.month], [today, month]);
            },
            { now: new Date(instant) },
        );
    }
});

void test("R5: households add to the month total and persons are another cut of the same amounts", async () => {
    await withDashboardWorld(async (w) => {
        await w.card(w.ana, { name: "Este mes", cutOffDay: 5, debtInCents: 70_000 });
        await w.designExample();
        const body = await w.board(w.ana);
        const owes = body.owes as Row;
        assert.deepEqual(owes.month, {
            month: "2026-12",
            cardsInCents: 420_000,
            householdsInCents: 80_000,
            totalInCents: 500_000,
        });
        assert.equal(
            (owes.persons as Row[]).reduce((sum, person) => sum + Number(person.iOweInCents), 0),
            80_000,
        );
        assert.equal(body.netInCents, ((body.owed as Row).totalInCents as number) - 500_000);
    });
});
