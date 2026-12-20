import { test } from "node:test";
import assert from "node:assert/strict";
import { Money } from "../src/domain/value-objects/money.js";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

async function cardsWorld(w: DashboardWorld) {
    const azul = await w.card(w.ana, { name: "Azul", debtInCents: 350_000 });
    await w.purchase(w.ana, azul);
    const roja = await w.card(w.ana, { name: "Roja", cutOffDay: null, debtInCents: 20_000 });
    const verde = await w.card(w.ana, { name: "Verde", cutOffDay: 5, debtInCents: 70_000 });
    return { azul, roja, verde };
}

const cardsOf = async (w: DashboardWorld): Promise<Row[]> => ((await w.board(w.ana)).owes as Row).cards as Row[];

void test("R4: one row per card with cutoff, payment window, limit, debt and the month amount, ordered by payment date", async () => {
    await withDashboardWorld(async (w) => {
        const { azul, roja, verde } = await cardsWorld(w);
        const cards = await cardsOf(w);
        assert.deepEqual(
            cards.map((card) => card.accountId),
            [azul.id, verde.id, roja.id],
        );
        assert.deepEqual(Object.keys(cards[0]).sort(), [
            "accountId",
            "availableCreditInCents",
            "creditLimitInCents",
            "currentPaymentDueDate",
            "cutOffDay",
            "daysUntilCutOff",
            "daysUntilPaymentDue",
            "daysUntilStatementDue",
            "dueThisMonthInCents",
            "installmentDebtInCents",
            "installmentsDueAtCutOffInCents",
            "name",
            "nextCutOffDate",
            "nextPaymentDueDate",
            "owedToMeInCents",
            "ownShareInCents",
            "payableInCents",
            "paymentDueDays",
            "statementBalanceInCents",
            "statementCutOffDate",
            "statementDueDate",
            "statementPaidInCents",
            "totalDebtInCents",
            "unbilledInCents",
            "usedCreditInCents",
        ]);
        const [blue, green, red] = cards;
        assert.deepEqual(
            [
                green.cutOffDay,
                green.nextCutOffDate,
                green.currentPaymentDueDate,
                green.daysUntilPaymentDue,
                green.dueThisMonthInCents,
            ],
            [5, "2027-01-05", "2026-12-25", 13, 70_000],
        );
        assert.deepEqual(
            [
                blue.nextCutOffDate,
                blue.daysUntilCutOff,
                blue.paymentDueDays,
                blue.currentPaymentDueDate,
                blue.nextPaymentDueDate,
                blue.daysUntilPaymentDue,
                blue.dueThisMonthInCents,
            ],
            ["2026-12-15", 3, 20, null, "2027-01-04", null, 350_000],
        );
        assert.deepEqual(
            [
                blue.statementCutOffDate,
                blue.statementDueDate,
                blue.daysUntilStatementDue,
                blue.statementBalanceInCents,
                blue.statementPaidInCents,
                blue.payableInCents,
                blue.unbilledInCents,
            ],
            ["2026-11-15", "2026-12-05", -7, 350_000, 0, 350_000, 0],
        );
        assert.deepEqual(
            [green.statementCutOffDate, green.statementDueDate, green.daysUntilStatementDue, green.payableInCents],
            ["2026-12-05", "2026-12-25", 13, 70_000],
        );
        assert.deepEqual(
            [blue.creditLimitInCents, blue.usedCreditInCents, blue.availableCreditInCents],
            [10_000_000, 350_000, 10_000_000 - 350_000 - 160_000],
        );
        assert.deepEqual(
            [blue.installmentDebtInCents, blue.totalDebtInCents, blue.installmentsDueAtCutOffInCents],
            [160_000, 510_000, 40_000],
        );
        assert.deepEqual(
            [
                red.cutOffDay,
                red.nextCutOffDate,
                red.daysUntilCutOff,
                red.paymentDueDays,
                red.currentPaymentDueDate,
                red.nextPaymentDueDate,
                red.daysUntilPaymentDue,
            ],
            [null, null, null, null, null, null, null],
        );
        assert.deepEqual(
            [
                red.statementCutOffDate,
                red.statementDueDate,
                red.daysUntilStatementDue,
                red.statementBalanceInCents,
                red.statementPaidInCents,
                red.payableInCents,
                red.unbilledInCents,
            ],
            [null, null, null, null, null, null, null],
        );
        assert.deepEqual(
            [red.usedCreditInCents, red.installmentDebtInCents, red.totalDebtInCents, red.dueThisMonthInCents],
            [20_000, 0, 20_000, 20_000],
        );
    });
});

void test("R4 R14: the cutoff fields equal GET /cuentas/cortes and the debts equal GET /cuentas/{id}/resumen", async () => {
    await withDashboardWorld(async (w) => {
        const { azul, verde } = await cardsWorld(w);
        const cutoffs = (await w.app.call("GET", "/api/v1/cuentas/cortes", w.ana)).body as unknown as Row[];
        const cards = await cardsOf(w);
        for (const card of [azul, verde]) {
            const dashboard = cards.find((row) => row.accountId === card.id);
            const source = cutoffs.find((row) => row.accountId === card.id);
            assert.ok(dashboard && source);
            for (const key of [
                "name",
                "cutOffDay",
                "nextCutOffDate",
                "daysUntilCutOff",
                "paymentDueDays",
                "currentPaymentDueDate",
                "nextPaymentDueDate",
                "daysUntilPaymentDue",
                "creditLimitInCents",
                "availableCreditInCents",
                "installmentsDueAtCutOffInCents",
                "statementCutOffDate",
                "statementDueDate",
                "daysUntilStatementDue",
                "statementBalanceInCents",
                "statementPaidInCents",
                "payableInCents",
                "unbilledInCents",
            ]) {
                assert.equal(dashboard[key], source[key], key);
            }
            assert.equal(dashboard.usedCreditInCents, source.balanceInCents);
            const summary = (await w.app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, w.ana)).body;
            assert.equal(dashboard.installmentDebtInCents, summary.installmentDebtInCents);
            assert.equal(dashboard.totalDebtInCents, summary.totalDebtInCents);
        }
    });
});

void test("R4: a card with balance in favor has zero used credit and a total equal to its installment debt", async () => {
    await withDashboardWorld(async (w) => {
        const card = await w.card(w.ana, { name: "Favor" });
        card.refund(Money.fromCents(4_000));
        await w.repos.accountRepository.save(card);
        const [row] = await cardsOf(w);
        assert.deepEqual([row.usedCreditInCents, row.totalDebtInCents, row.dueThisMonthInCents], [0, 0, 0]);
    });
});

void test("R4: debit and cash accounts and other users' cards never appear", async () => {
    await withDashboardWorld(async (w) => {
        await w.debit(w.ana, 1_000);
        await w.card(w.beto, { name: "De Beto", debtInCents: 9_000 });
        assert.deepEqual(await cardsOf(w), []);
    });
});
