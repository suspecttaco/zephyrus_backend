import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Movement } from "../src/domain/entities/movement.js";
import { MovementType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import type { Actor, Body } from "./support/entities-support.js";
import { seedCard, seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";
import type { CycleHttpWorld } from "./support/statement-cycle-world.js";
import { fund } from "./support/dashboard-world.js";
import { DEC_20 } from "./support/statement-payable-world.js";

const CUTOFFS = "/api/v1/cuentas/cortes";
const BOARD = "/api/v1/tablero";
const MAZATLAN = "America/Mazatlan";
const DEC_24 = new Date("2026-12-24T19:00:00.000Z");

const statement = (row: Body) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];
const rowsOf = (body: unknown): Body[] => body as Body[];

async function spend(w: CycleHttpWorld, who: Actor, accountId: string, cents: number, date: string): Promise<void> {
    const reply = await w.app.call("POST", `/api/v1/cuentas/${accountId}/movimientos`, who, {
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
        assert.equal(boardBefore.dueThisMonthInCents, 130_000);

        // El pago de tarjeta es siempre una TRANSFER hacia ella; con fecha explicita el caso no depende del reloj real.
        const paid = await w.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, w.ana, {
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
        assert.equal(boardAfter.dueThisMonthInCents, 90_000);
        assert.equal(boardAfter.usedCreditInCents, 90_000);
    }, DEC_20);
});

void test("R3 R6 R7: the human's case end to end: zero payable, no payment on the board, later spending still owed", async () => {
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
        assert.equal(row.dueThisMonthInCents, 182_483);
        assert.deepEqual(owes.month, {
            month: "2026-12",
            cardsInCents: 182_483,
            householdsInCents: 0,
            totalInCents: 182_483,
        });
        const upcoming = reply.body.upcoming as Body;
        assert.deepEqual(
            (upcoming.items as Body[]).filter((item) => item.kind === "CARD_PAYMENT"),
            [],
        );
        assert.equal((reply.body.accounts as Body).creditUsedInCents, 182_483);
    }, DEC_20);
});

void test("R1 R3 R4 R6: cut on the 18th, paid on 7 January, with later spending and installments on both sides", async () => {
    await withCycleWorld(async (w) => {
        const card = await seedCard(w.repos, w.ana.user.id, { cutOffDay: 18 });
        const debit = await fund(w.repos, await seedDebit(w.repos, w.ana.user.id), 500_000);
        const board = async () => {
            const reply = await w.app.call("GET", BOARD, w.ana);
            assert.equal(reply.status, 200);
            const owes = reply.body.owes as Body;
            const [row] = owes.cards as Body[];
            const items = (reply.body.upcoming as Body).items as Body[];
            assert.equal(Number(row.payableInCents) + Number(row.unbilledInCents), row.usedCreditInCents);
            assert.equal(row.dueThisMonthInCents, row.usedCreditInCents);
            assert.equal((owes.month as Body).cardsInCents, row.usedCreditInCents);
            assert.equal((owes.month as Body).totalInCents, row.usedCreditInCents);
            assert.equal(reply.body.netInCents, -Number(row.usedCreditInCents));
            return {
                split: [row.payableInCents, row.unbilledInCents, row.dueThisMonthInCents],
                dueDate: row.statementDueDate,
                payments: items.filter((i) => i.kind === "CARD_PAYMENT").map((i) => [i.dueDate, i.amountInCents]),
            };
        };
        await spend(w, w.ana, card.id, 300_000, "2026-12-10T19:00:00.000Z");
        await spend(w, w.ana, card.id, 50_000, "2026-12-20T19:00:00.000Z");
        assert.deepEqual(await board(), {
            split: [300_000, 50_000, 350_000],
            dueDate: "2027-01-07",
            payments: [["2027-01-07", 300_000]],
        });

        // Cada mensualidad cargada cae en el lado de su fecha.
        for (const [installmentNumber, date] of [
            [1, "2026-12-15"],
            [2, "2026-12-19"],
        ] as const) {
            const stored = (await w.repos.accountRepository.findById(card.id)) ?? assert.fail("card");
            stored.applyMovement(MovementType.EXPENSE, Money.fromCents(10_000));
            await w.repos.accountRepository.save(stored);
            await w.repos.movementRepository.save(
                Movement.create({
                    id: randomUUID(),
                    accountId: card.id,
                    type: MovementType.EXPENSE,
                    amountInCents: 10_000,
                    description: "Mensualidad",
                    date: new Date(`${date}T19:00:00.000Z`),
                    installmentPurchaseId: randomUUID(),
                    installmentNumber,
                }),
            );
        }
        assert.deepEqual((await board()).split, [310_000, 60_000, 370_000]);

        const paid = await w.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, w.ana, {
            type: "TRANSFER",
            destinationAccountId: card.id,
            amountInCents: 100_000,
            description: "Pago de tarjeta",
            date: "2026-12-22T19:00:00.000Z",
        });
        assert.equal(paid.status, 201, JSON.stringify(paid.body));
        const after = await board();
        assert.deepEqual(after.split, [210_000, 60_000, 270_000]);
        assert.deepEqual(after.payments, [["2027-01-07", 210_000]]);
    }, DEC_24);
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
