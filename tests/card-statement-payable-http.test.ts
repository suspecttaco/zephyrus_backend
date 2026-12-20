import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor, Body } from "./support/entities-support.js";
import { seedCard, seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";
import type { CycleHttpWorld } from "./support/statement-cycle-world.js";
import { fund } from "./support/dashboard-world.js";
import { DEC_20 } from "./support/statement-payable-world.js";

const CUTOFFS = "/api/v1/cuentas/cortes";
const BOARD = "/api/v1/tablero";
const MAZATLAN = "America/Mazatlan";

const statement = (row: Body) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];
const rowsOf = (body: unknown): Body[] => body as Body[];

async function spend(w: CycleHttpWorld, who: Actor, accountId: string, cents: number, date: string): Promise<void> {
    const reply = await w.app.call("POST", `/api/v1/accounts/${accountId}/movements`, who, {
        type: "EXPENSE",
        amountInCents: cents,
        category: "ENTERTAINMENT",
        description: "Compra",
        date,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

async function cutoffOf(w: CycleHttpWorld, who: Actor, accountId: string): Promise<Body> {
    const reply = await w.app.call("GET", CUTOFFS, who);
    assert.equal(reply.status, 200);
    return rowsOf(reply.body).find((row) => row.accountId === accountId) ?? assert.fail("cutoff row missing");
}

async function boardCard(w: CycleHttpWorld, who: Actor, accountId: string): Promise<Body> {
    const reply = await w.app.call("GET", BOARD, who);
    assert.equal(reply.status, 200);
    return (
        ((reply.body.owes as Body).cards as Body[]).find((row) => row.accountId === accountId) ?? assert.fail("card")
    );
}

void test("R4 R5 R7: charges, a card payment and both endpoints end to end with the previous fields untouched", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { name: "BBVA Azul", cutOffDay: 6 });
        const debit = await fund(w.repos, await seedDebit(w.repos, w.ana.user.id), 500_000);
        await spend(w, w.ana, card.id, 100_000, "2026-11-20T19:00:00.000Z");
        await spend(w, w.ana, card.id, 30_000, "2026-12-10T19:00:00.000Z");

        const before = await cutoffOf(w, w.ana, card.id);
        assert.deepEqual(statement(before), [100_000, 0, 100_000, 30_000]);
        assert.deepEqual(
            [before.statementCutOffDate, before.statementDueDate, before.daysUntilStatementDue],
            ["2026-12-06", "2026-12-26", 6],
        );
        const boardBefore = await boardCard(w, w.ana, card.id);
        assert.deepEqual(statement(boardBefore), statement(before));
        assert.equal(boardBefore.dueThisMonthInCents, 100_000);

        // El pago de tarjeta es siempre una TRANSFER hacia ella; con fecha explicita el caso no depende del reloj real.
        const paid = await w.app.call("POST", `/api/v1/accounts/${debit.id}/movements`, w.ana, {
            type: "TRANSFER",
            destinationAccountId: card.id,
            amountInCents: 40_000,
            description: "Pago de tarjeta",
            date: "2026-12-15T19:00:00.000Z",
        });
        assert.equal(paid.status, 201, JSON.stringify(paid.body));
        const after = await cutoffOf(w, w.ana, card.id);
        assert.deepEqual(statement(after), [100_000, 40_000, 60_000, 30_000]);
        assert.deepEqual([after.balanceInCents, before.balanceInCents], [90_000, 130_000]);
        for (const key of [
            "nextCutOffDate",
            "daysUntilCutOff",
            "paymentDueDays",
            "currentPaymentDueDate",
            "nextPaymentDueDate",
            "daysUntilPaymentDue",
            "creditLimitInCents",
            "installmentsDueAtCutOffInCents",
        ]) {
            assert.equal(after[key], before[key], key);
        }
        const boardAfter = await boardCard(w, w.ana, card.id);
        assert.deepEqual(statement(boardAfter), statement(after));
        assert.equal(boardAfter.dueThisMonthInCents, 60_000);
        assert.equal(boardAfter.usedCreditInCents, 90_000);
    }, DEC_20);
});

void test("R3 R6 R7: the human's case end to end: zero payable, no payment on the board, full balance still visible", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { name: "BBVA Azul", cutOffDay: 6 });
        await spend(w, w.ana, card.id, 100_000, "2026-12-10T19:00:00.000Z");
        await spend(w, w.ana, card.id, 82_483, "2026-12-18T19:00:00.000Z");
        const reply = await w.app.call("GET", BOARD, w.ana);
        assert.equal(reply.status, 200);
        const owes = reply.body.owes as Body;
        const [row] = owes.cards as Body[];
        assert.deepEqual(statement(row), [0, 0, 0, 182_483]);
        assert.equal(row.usedCreditInCents, 182_483);
        assert.deepEqual(owes.month, { month: "2026-12", cardsInCents: 0, householdsInCents: 0, totalInCents: 0 });
        const upcoming = reply.body.upcoming as Body;
        assert.deepEqual(
            (upcoming.items as Body[]).filter((item) => item.kind === "CARD_PAYMENT"),
            [],
        );
        assert.equal((reply.body.accounts as Body).creditUsedInCents, 182_483);
    }, DEC_20);
});

void test("R12: the movements of another user never change my payable and the global admin sees only its own", async () => {
    await withCycleWorld(async (w) => {
        const mine = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 6 });
        await spend(w, w.ana, mine.id, 10_000, "2026-11-20T19:00:00.000Z");
        const before = statement(await cutoffOf(w, w.ana, mine.id));
        const theirs = await seedCard(w.repos, w.beto.user.id, { cutOffDay: 6 });
        await spend(w, w.beto, theirs.id, 90_000, "2026-12-10T19:00:00.000Z");
        await spend(w, w.beto, theirs.id, 5_000, "2026-11-20T19:00:00.000Z");
        assert.deepEqual(statement(await cutoffOf(w, w.ana, mine.id)), before);
        const asAdmin = await w.app.call("GET", CUTOFFS, w.admin);
        assert.deepEqual(asAdmin.body, []);
        const adminBoard = await w.app.call("GET", BOARD, w.admin);
        assert.deepEqual((adminBoard.body.owes as Body).cards, []);
    }, DEC_20);
});

void test("R12: 401 without a token and 400 for an undeclared query on both endpoints", async () => {
    await withCycleWorld(async (w) => {
        assert.equal((await w.app.call("GET", CUTOFFS)).status, 401);
        assert.equal((await w.app.call("GET", BOARD)).status, 401);
        assert.equal((await w.app.call("GET", `${CUTOFFS}?x=1`, w.ana)).status, 400);
        assert.equal((await w.app.call("GET", `${BOARD}?x=1`, w.ana)).status, 400);
        assert.equal((await w.app.call("GET", CUTOFFS, w.lector)).status, 200);
    }, DEC_20);
});

void test("R10: the same instant is a different day for two users and falls on a different statement", async () => {
    await withCycleWorld(async (w) => {
        const zone = await w.app.call("PATCH", `/api/v1/usuarios/${w.ana.user.id}/preferencias`, w.ana, {
            timeZone: MAZATLAN,
        });
        assert.equal(zone.status, 200, JSON.stringify(zone.body));
        const instant = "2026-12-18T06:30:00.000Z";
        const inMazatlan = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 18 });
        const inMexico = await seedCard(w.repos, w.beto.user.id, { cutOffDay: 18 });
        await spend(w, w.ana, inMazatlan.id, 4_000, instant);
        await spend(w, w.beto, inMexico.id, 4_000, instant);
        assert.deepEqual(statement(await cutoffOf(w, w.ana, inMazatlan.id)), [4_000, 0, 4_000, 0]);
        assert.deepEqual(statement(await cutoffOf(w, w.beto, inMexico.id)), [0, 0, 0, 4_000]);
    }, DEC_20);
});
