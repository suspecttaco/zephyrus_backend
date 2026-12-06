import { test } from "node:test";
import assert from "node:assert/strict";
import { createComputeTasks } from "../src/application/compute/index.js";

const tasks = createComputeTasks({ threadId: 0 });

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const CAT1 = "10000000-0000-4000-8000-000000000001";
const CAT2 = "10000000-0000-4000-8000-000000000002";
const CAT3 = "10000000-0000-4000-8000-000000000003";

void test("R1/R5: household-balance ordena por neto desc y userId, suma el gasto y lo que se debe", () => {
    const result = tasks["reports.household-balance"]({
        expenses: [{ amountInCents: 1000 }, { amountInCents: 2550 }],
        nets: [
            { userId: C, netInCents: -500 },
            { userId: B, netInCents: 0 },
            { userId: A, netInCents: 300 },
            { userId: "d", netInCents: 200 },
        ],
    });
    assert.deepEqual(result, {
        period: { expenseCount: 2, expensesInCents: 3550 },
        members: [
            { userId: A, netInCents: 300 },
            { userId: "d", netInCents: 200 },
            { userId: B, netInCents: 0 },
            { userId: C, netInCents: -500 },
        ],
        totalOwedInCents: 500,
    });
    assert.deepEqual(tasks["reports.household-balance"]({ expenses: [], nets: [] }), {
        period: { expenseCount: 0, expensesInCents: 0 },
        members: [],
        totalOwedInCents: 0,
    });
});

void test("R1/R5: personal-balance separa activos, credito usado, saldo a favor y reserva", () => {
    const result = tasks["reports.personal-balance"]({
        accounts: [
            {
                id: "3",
                name: "Tarjeta",
                type: "CREDIT",
                balanceInCents: 25_000,
                creditLimitInCents: 100_000,
                installmentReservedInCents: 12_000,
            },
            {
                id: "4",
                name: "Tarjeta con favor",
                type: "CREDIT",
                balanceInCents: -8_000,
                creditLimitInCents: 50_000,
                installmentReservedInCents: 0,
            },
            {
                id: "1",
                name: "Nomina",
                type: "DEBIT",
                balanceInCents: 80_000,
                creditLimitInCents: null,
                installmentReservedInCents: 0,
            },
        ],
        installmentDebtInCents: 12_000,
    });
    assert.deepEqual(
        result.accounts.map((row) => [
            row.id,
            row.usedCreditInCents,
            row.balanceInFavorInCents,
            row.availableCreditInCents,
        ]),
        [
            ["1", null, null, null],
            ["3", 25_000, 0, 63_000],
            ["4", 0, 8_000, 50_000],
        ],
    );
    assert.deepEqual(
        [
            result.assetsInCents,
            result.creditUsedInCents,
            result.creditBalanceInFavorInCents,
            result.creditLimitInCents,
            result.availableCreditInCents,
            result.creditUtilizationPercent,
            result.installmentDebtInCents,
            result.netWorthInCents,
        ],
        [80_000, 25_000, 8_000, 150_000, 113_000, 24.67, 12_000, 63_000],
    );
});

void test("R1: personal-balance sin cuentas da ceros y utilizacion nula", () => {
    assert.deepEqual(tasks["reports.personal-balance"]({ accounts: [], installmentDebtInCents: 0 }), {
        accounts: [],
        assetsInCents: 0,
        creditUsedInCents: 0,
        creditBalanceInFavorInCents: 0,
        creditLimitInCents: 0,
        availableCreditInCents: 0,
        creditUtilizationPercent: null,
        installmentDebtInCents: 0,
        netWorthInCents: 0,
    });
});

const EXPENSES = [
    { id: "e1", categoryId: CAT1, paidBy: A, amountInCents: 1000 },
    { id: "e2", categoryId: CAT2, paidBy: B, amountInCents: 3000 },
    { id: "e3", categoryId: CAT1, paidBy: A, amountInCents: 2000 },
];
const SHARES = [
    { expenseId: "e1", userId: A, amountInCents: 500 },
    { expenseId: "e1", userId: B, amountInCents: 500 },
    { expenseId: "e2", userId: A, amountInCents: 1000 },
    { expenseId: "e2", userId: C, amountInCents: 1000 },
    { expenseId: "e3", userId: B, amountInCents: 1500 },
    { expenseId: "ghost", userId: C, amountInCents: 9999 },
];

void test("R2/R5: household-distribution con valores a mano, parte implicita del pagador y participacion huerfana ignorada", () => {
    const result = tasks["reports.household-distribution"]({ expenses: EXPENSES, shares: SHARES });
    assert.deepEqual(result, {
        expenseCount: 3,
        totalInCents: 6000,
        byCategory: [
            { categoryId: CAT1, count: 2, totalInCents: 3000, percent: 50 },
            { categoryId: CAT2, count: 1, totalInCents: 3000, percent: 50 },
        ],
        // e2: B paga 3000, asignado 2000 -> B absorbe 1000; e3: A paga 2000, asignado 1500 -> A absorbe 500
        byPerson: [
            { userId: A, paidInCents: 3000, owedInCents: 2000 },
            { userId: B, paidInCents: 3000, owedInCents: 3000 },
            { userId: C, paidInCents: 0, owedInCents: 1000 },
        ],
    });
    const sum = (
        rows: { totalInCents?: number; paidInCents?: number; owedInCents?: number }[],
        key: "totalInCents" | "paidInCents" | "owedInCents",
    ) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
    assert.equal(sum(result.byCategory, "totalInCents"), result.totalInCents);
    assert.equal(sum(result.byPerson, "paidInCents"), result.totalInCents);
    assert.equal(sum(result.byPerson, "owedInCents"), result.totalInCents);
});

void test("R2/R5: household-distribution no depende del orden de entrada y con total 0 el porcentaje es 0", () => {
    const forward = tasks["reports.household-distribution"]({ expenses: EXPENSES, shares: SHARES });
    const reversed = tasks["reports.household-distribution"]({
        expenses: [...EXPENSES].reverse(),
        shares: [...SHARES].reverse(),
    });
    assert.deepEqual(reversed, forward);
    assert.deepEqual(tasks["reports.household-distribution"]({ expenses: [], shares: [] }), {
        expenseCount: 0,
        totalInCents: 0,
        byCategory: [],
        byPerson: [],
    });
});

void test("R2: los porcentajes se redondean a 2 decimales", () => {
    const result = tasks["reports.household-distribution"]({
        expenses: [
            { id: "x", categoryId: CAT1, paidBy: A, amountInCents: 100 },
            { id: "y", categoryId: CAT2, paidBy: A, amountInCents: 200 },
        ],
        shares: [],
    });
    assert.deepEqual(
        result.byCategory.map((row) => row.percent),
        [66.67, 33.33],
    );
});

void test("R2/R5: personal-distribution agrupa por cuenta y categoria, sin categoria es OTHER, cuenta ajena ignorada", () => {
    const result = tasks["reports.personal-distribution"]({
        accounts: [
            { id: "a1", name: "Debito" },
            { id: "a2", name: "Tarjeta" },
        ],
        movements: [
            { accountId: "a1", category: "GROCERIES", amountInCents: 3000 },
            { accountId: "a2", category: null, amountInCents: 1000 },
            { accountId: "a1", category: null, amountInCents: 1000 },
            { accountId: "other", category: "GROCERIES", amountInCents: 7777 },
        ],
    });
    assert.deepEqual(result, {
        totalInCents: 5000,
        byAccount: [
            { accountId: "a1", name: "Debito", totalInCents: 4000, percent: 80 },
            { accountId: "a2", name: "Tarjeta", totalInCents: 1000, percent: 20 },
        ],
        byCategory: [
            { category: "GROCERIES", totalInCents: 3000, percent: 60 },
            { category: "OTHER", totalInCents: 2000, percent: 40 },
        ],
    });
    assert.deepEqual(tasks["reports.personal-distribution"]({ accounts: [], movements: [] }), {
        totalInCents: 0,
        byAccount: [],
        byCategory: [],
    });
});

const MS = (iso: string) => Date.parse(iso);

void test("R4/R5: budget-vs-actual consume en el periodo propio, igual al limite no excede y calcula desvio", () => {
    const result = tasks["reports.budget-vs-actual"]({
        window: { fromMs: MS("2026-11-01T00:00:00Z"), toMs: MS("2026-12-01T00:00:00Z") },
        budgets: [
            // Presupuesto trimestral: un gasto de octubre cuenta aunque el filtro sea noviembre.
            {
                budgetId: "b1",
                categoryId: CAT1,
                limitInCents: 10_000,
                fromMs: MS("2026-10-01T00:00:00Z"),
                toMs: MS("2027-01-01T00:00:00Z"),
            },
            {
                budgetId: "b2",
                categoryId: CAT2,
                limitInCents: 5000,
                fromMs: MS("2026-11-01T00:00:00Z"),
                toMs: MS("2026-12-01T00:00:00Z"),
            },
            {
                budgetId: "b3",
                categoryId: CAT3,
                limitInCents: 4000,
                fromMs: MS("2026-11-01T00:00:00Z"),
                toMs: MS("2026-12-01T00:00:00Z"),
            },
        ],
        expenses: [
            { categoryId: CAT1, amountInCents: 4000, dateMs: MS("2026-10-15T00:00:00Z") },
            { categoryId: CAT1, amountInCents: 3000, dateMs: MS("2026-11-15T00:00:00Z") },
            { categoryId: CAT2, amountInCents: 5000, dateMs: MS("2026-11-30T23:59:59Z") },
            { categoryId: CAT2, amountInCents: 700, dateMs: MS("2026-12-01T00:00:00Z") },
            {
                categoryId: "40000000-0000-4000-8000-000000000004",
                amountInCents: 900,
                dateMs: MS("2026-11-02T00:00:00Z"),
            },
            {
                categoryId: "40000000-0000-4000-8000-000000000004",
                amountInCents: 100,
                dateMs: MS("2026-10-02T00:00:00Z"),
            },
        ],
    });
    assert.deepEqual(result, {
        rows: [
            {
                budgetId: "b2",
                categoryId: CAT2,
                limitInCents: 5000,
                consumedInCents: 5000,
                remainingInCents: 0,
                deviationInCents: 0,
                usedPercent: 100,
                exceeded: false,
            },
            {
                budgetId: "b1",
                categoryId: CAT1,
                limitInCents: 10_000,
                consumedInCents: 7000,
                remainingInCents: 3000,
                deviationInCents: -3000,
                usedPercent: 70,
                exceeded: false,
            },
            {
                budgetId: "b3",
                categoryId: CAT3,
                limitInCents: 4000,
                consumedInCents: 0,
                remainingInCents: 4000,
                deviationInCents: -4000,
                usedPercent: 0,
                exceeded: false,
            },
        ],
        unbudgeted: [{ categoryId: "40000000-0000-4000-8000-000000000004", spentInCents: 900 }],
        totals: { limitInCents: 19_000, consumedInCents: 12_000, deviationInCents: -7000, usedPercent: 63.16 },
    });
});

void test("R4: un presupuesto excedido tiene desvio positivo, restante negativo y exceeded", () => {
    const window = { fromMs: 0, toMs: 1000 };
    const result = tasks["reports.budget-vs-actual"]({
        window,
        budgets: [{ budgetId: "b", categoryId: CAT1, limitInCents: 1000, fromMs: 0, toMs: 1000 }],
        expenses: [{ categoryId: CAT1, amountInCents: 1001, dateMs: 10 }],
    });
    assert.deepEqual(result.rows[0], {
        budgetId: "b",
        categoryId: CAT1,
        limitInCents: 1000,
        consumedInCents: 1001,
        remainingInCents: -1,
        deviationInCents: 1,
        usedPercent: 100.1,
        exceeded: true,
    });
});

void test("R4: sin presupuestos hay totales 0, usedPercent nulo y todo el gasto del periodo como sin presupuesto", () => {
    const result = tasks["reports.budget-vs-actual"]({
        window: { fromMs: 0, toMs: 100 },
        budgets: [],
        expenses: [
            { categoryId: CAT1, amountInCents: 300, dateMs: 1 },
            { categoryId: CAT2, amountInCents: 500, dateMs: 2 },
            { categoryId: CAT2, amountInCents: 5, dateMs: 100 },
        ],
    });
    assert.deepEqual(result, {
        rows: [],
        unbudgeted: [
            { categoryId: CAT2, spentInCents: 500 },
            { categoryId: CAT1, spentInCents: 300 },
        ],
        totals: { limitInCents: 0, consumedInCents: 0, deviationInCents: 0, usedPercent: null },
    });
});

void test("R4: budget-vs-actual no depende del orden de entrada", () => {
    const input = {
        window: { fromMs: 0, toMs: 100 },
        budgets: [
            { budgetId: "b1", categoryId: CAT1, limitInCents: 100, fromMs: 0, toMs: 100 },
            { budgetId: "b2", categoryId: CAT2, limitInCents: 100, fromMs: 0, toMs: 100 },
        ],
        expenses: [
            { categoryId: CAT1, amountInCents: 50, dateMs: 1 },
            { categoryId: CAT2, amountInCents: 50, dateMs: 2 },
            { categoryId: CAT3, amountInCents: 5, dateMs: 3 },
        ],
    };
    const reversed = { ...input, budgets: [...input.budgets].reverse(), expenses: [...input.expenses].reverse() };
    assert.deepEqual(tasks["reports.budget-vs-actual"](reversed), tasks["reports.budget-vs-actual"](input));
});
