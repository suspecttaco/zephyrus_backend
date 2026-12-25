import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";
import { contextOf, dashboardUseCase } from "./support/dashboard-use-case.js";
import { DEC_20, charge, initialDebt, newCard, newDebit, pay, refund } from "./support/statement-payable-world.js";

type Row = Record<string, unknown>;

const DEC_28 = new Date("2026-12-28T19:00:00.000Z");

const owes = (body: Row): Row => body.owes as Row;
const cardOf = (body: Row, id: string): Row =>
    (owes(body).cards as Row[]).find((card) => card.accountId === id) ?? assert.fail("card missing");
const payments = (body: Row): Row[] =>
    ((body.upcoming as Row).items as Row[]).filter((item) => item.kind === "CARD_PAYMENT");
const fields = (card: Row) => [
    card.statementBalanceInCents,
    card.statementPaidInCents,
    card.payableInCents,
    card.unbilledInCents,
    card.dueThisMonthInCents,
];

async function humanCase(w: DashboardWorld) {
    const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
    for (const [cents, date] of [
        [100_000, "2026-12-10T19:00:00Z"],
        [60_000, "2026-12-12T19:00:00Z"],
        [22_483, "2026-12-18T19:00:00Z"],
    ] as const)
        await charge(w.repos, card, cents, date);
    return card;
}

void test("R1 R3: with the closed statement at zero the spending after the cutoff counts and creates no payment", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await humanCase(w);
            const body = await w.board(w.ana);
            const row = cardOf(body, card.id);
            assert.deepEqual(fields(row), [0, 0, 0, 182_483, 182_483]);
            assert.deepEqual(
                [row.usedCreditInCents, row.totalDebtInCents, row.statementDueDate],
                [182_483, 182_483, "2026-12-26"],
            );
            assert.deepEqual(owes(body).month, {
                month: "2026-12",
                cardsInCents: 182_483,
                householdsInCents: 0,
                totalInCents: 182_483,
            });
            assert.deepEqual(payments(body), []);
            assert.equal(body.netInCents, -182_483);
            assert.equal((body.accounts as Row).creditUsedInCents, 182_483);
        },
        { now: DEC_20 },
    );
});

void test("R2 R6 R7: an unpaid statement and the later charges count in the month and the statement appears as a payment on its due date", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            await charge(w.repos, card, 100_000, "2026-11-20T19:00:00Z");
            await charge(w.repos, card, 30_000, "2026-12-10T19:00:00Z");
            const body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, card.id)), [100_000, 0, 100_000, 30_000, 130_000]);
            assert.equal((owes(body).month as Row).cardsInCents, 130_000);
            const [payment] = payments(body);
            assert.deepEqual(
                [payment.dueDate, payment.amountInCents, payment.daysUntilDue, payment.overdue, payment.sourceId],
                ["2026-12-26", 100_000, 6, false, card.id],
            );
            assert.equal(payments(body).length, 1);
        },
        { now: DEC_20 },
    );
});

void test("R2 R6: a partial payment lowers the statement and a full payment removes the item", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            const debit = await newDebit(w.repos, w.ana.user.id);
            await charge(w.repos, card, 100_000, "2026-11-20T19:00:00Z");
            await charge(w.repos, card, 30_000, "2026-12-10T19:00:00Z");
            await pay(w.repos, debit, card, 40_000, "2026-12-15T19:00:00Z");
            let body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, card.id)), [100_000, 40_000, 60_000, 30_000, 90_000]);
            assert.equal(payments(body)[0].amountInCents, 60_000);
            await pay(w.repos, debit, card, 90_000, "2026-12-16T19:00:00Z");
            body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, card.id)), [100_000, 100_000, 0, 0, 0]);
            assert.deepEqual(payments(body), []);
        },
        { now: DEC_20 },
    );
});

void test("R2: a refund does not count as payment, with and without later charges", async () => {
    await withDashboardWorld(
        async (w) => {
            const withCharges = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6, name: "Con cargos" });
            await charge(w.repos, withCharges, 100_000, "2026-11-20T19:00:00Z");
            await charge(w.repos, withCharges, 30_000, "2026-12-10T19:00:00Z");
            await refund(w.repos, withCharges, 20_000, "2026-12-12T19:00:00Z");
            const plain = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6, name: "Sin cargos" });
            await charge(w.repos, plain, 100_000, "2026-11-20T19:00:00Z");
            await refund(w.repos, plain, 20_000, "2026-12-12T19:00:00Z");
            const body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, withCharges.id)), [100_000, 0, 100_000, 10_000, 110_000]);
            assert.deepEqual(fields(cardOf(body, plain.id)), [100_000, 0, 80_000, 0, 80_000]);
            assert.equal((owes(body).month as Row).cardsInCents, 190_000);
        },
        { now: DEC_20 },
    );
});

void test("R6 R7: an overdue statement stays in the month with overdue true and a negative count", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            await charge(w.repos, card, 100_000, "2026-11-20T19:00:00Z");
            const body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, card.id)), [100_000, 0, 100_000, 0, 100_000]);
            const [payment] = payments(body);
            assert.deepEqual([payment.dueDate, payment.daysUntilDue, payment.overdue], ["2026-12-26", -2, true]);
        },
        { now: DEC_28 },
    );
});

void test("R1: a statement due in a previous month and still unpaid counts, and so does one due next month", async () => {
    await withDashboardWorld(
        async (w) => {
            const old = await newCard(w.repos, w.ana.user.id, { cutOffDay: 28, paymentDueDays: 1, name: "Vencida" });
            await charge(w.repos, old, 25_000, "2026-11-10T19:00:00Z");
            const next = await newCard(w.repos, w.ana.user.id, { cutOffDay: 18, name: "Proxima" });
            await charge(w.repos, next, 40_000, "2026-12-10T19:00:00Z");
            const body = await w.board(w.ana);
            const oldRow = cardOf(body, old.id);
            assert.deepEqual([oldRow.statementDueDate, oldRow.dueThisMonthInCents], ["2026-11-29", 25_000]);
            const nextRow = cardOf(body, next.id);
            assert.deepEqual(
                [nextRow.statementDueDate, nextRow.payableInCents, nextRow.dueThisMonthInCents],
                ["2027-01-07", 40_000, 40_000],
            );
            assert.equal((owes(body).month as Row).cardsInCents, 65_000);
            assert.deepEqual(
                payments(body).map((item) => [item.dueDate, item.amountInCents, item.overdue]),
                [
                    ["2026-11-29", 25_000, true],
                    ["2027-01-07", 40_000, false],
                ],
            );
            assert.deepEqual(
                (owes(body).cards as Row[]).map((row) => row.accountId),
                [old.id, next.id],
            );
        },
        { now: DEC_20 },
    );
});

void test("R3: a card without cutoff counts its balance and has the seven fields in null", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await w.card(w.ana, { name: "Sin corte", cutOffDay: null, debtInCents: 20_000 });
            const body = await w.board(w.ana);
            const row = cardOf(body, card.id);
            assert.deepEqual(fields(row), [null, null, null, null, 20_000]);
            assert.deepEqual(
                [row.statementCutOffDate, row.statementDueDate, row.daysUntilStatementDue],
                [null, null, null],
            );
            assert.equal((owes(body).month as Row).cardsInCents, 20_000);
            assert.deepEqual(payments(body), []);
        },
        { now: DEC_20 },
    );
});

void test("R3: a card with a cutoff but no payment days counts its charged debt and creates no payment", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6, paymentDueDays: null });
            await charge(w.repos, card, 30_000, "2026-11-20T19:00:00Z");
            await charge(w.repos, card, 10_000, "2026-12-10T19:00:00Z");
            const body = await w.board(w.ana);
            const row = cardOf(body, card.id);
            assert.deepEqual(fields(row), [30_000, 0, 30_000, 10_000, 40_000]);
            assert.deepEqual([row.statementDueDate, row.daysUntilStatementDue], [null, null]);
            assert.deepEqual(payments(body), []);
        },
        { now: DEC_20 },
    );
});

void test("R3: a new card and an opening balance", async () => {
    await withDashboardWorld(
        async (w) => {
            const fresh = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6, name: "Nueva" });
            const opening = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6, name: "Con saldo" });
            await initialDebt(w.repos, opening, 50_000);
            const body = await w.board(w.ana);
            assert.deepEqual(fields(cardOf(body, fresh.id)), [0, 0, 0, 0, 0]);
            assert.deepEqual(fields(cardOf(body, opening.id)), [50_000, 0, 50_000, 0, 50_000]);
        },
        { now: DEC_20 },
    );
});

void test("R8: net is recomputed and the other figures keep their meaning", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            await charge(w.repos, card, 100_000, "2026-11-20T19:00:00Z");
            await charge(w.repos, card, 30_000, "2026-12-10T19:00:00Z");
            const body = await w.board(w.ana);
            const row = cardOf(body, card.id);
            assert.deepEqual(
                [row.usedCreditInCents, row.totalDebtInCents, row.owedToMeInCents, row.ownShareInCents],
                [130_000, 130_000, 0, 130_000],
            );
            assert.equal((body.accounts as Row).creditUsedInCents, 130_000);
            assert.equal(body.netInCents, ((body.owed as Row).totalInCents as number) - 130_000);
            assert.equal((owes(body).month as Row).totalInCents, 130_000);
        },
        { now: DEC_20 },
    );
});

void test("R11: an overflowing band counts the balance instead of failing the board", async () => {
    await withDashboardWorld(
        async (w) => {
            const card = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            for (const day of [8, 9, 10])
                await charge(w.repos, card, 1_000, `2026-12-${String(day).padStart(2, "0")}T19:00:00Z`);
            const { useCase } = dashboardUseCase(w.repos, DEC_20, {}, 2);
            const summary = await useCase.execute({
                context: contextOf(w.ana.user.id),
                recentLimit: 10,
                upcomingDays: 30,
            });
            const [row] = summary.owes.cards;
            assert.deepEqual([row.payableInCents, row.statementDueDate, row.unbilledInCents], [null, null, null]);
            assert.equal(row.dueThisMonthInCents, 3_000);
            assert.equal(summary.owes.month.cardsInCents, 3_000);
            const payment = summary.upcoming.items.find((item) => item.kind === "CARD_PAYMENT");
            assert.deepEqual([payment?.dueDate, payment?.amountInCents], ["2026-12-26", 3_000]);
        },
        { now: DEC_20 },
    );
});

void test("R12: the movements of another user's card never change my payable", async () => {
    await withDashboardWorld(
        async (w) => {
            const mine = await newCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
            await charge(w.repos, mine, 10_000, "2026-11-20T19:00:00Z");
            const before = fields(cardOf(await w.board(w.ana), mine.id));
            const theirs = await newCard(w.repos, w.beto.user.id, { cutOffDay: 6 });
            await charge(w.repos, theirs, 90_000, "2026-12-10T19:00:00Z");
            await charge(w.repos, theirs, 5_000, "2026-11-20T19:00:00Z");
            assert.deepEqual(fields(cardOf(await w.board(w.ana), mine.id)), before);
        },
        { now: DEC_20 },
    );
});
