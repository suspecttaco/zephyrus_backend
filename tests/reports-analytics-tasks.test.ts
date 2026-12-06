import { test } from "node:test";
import assert from "node:assert/strict";
import { createComputeTasks } from "../src/application/compute/index.js";
import type { ComputeInput } from "../src/application/compute-pool.js";

const analytics = createComputeTasks({ threadId: 0 })["reports.household-analytics"];

type Input = ComputeInput<"reports.household-analytics">;

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const X = "00000000-0000-4000-8000-0000000000ff";

function monthsOf(flags: boolean[]): Input["months"] {
    return flags.map((complete, index) => ({
        month: `2026-${String(index + 1).padStart(2, "0")}`,
        fromMs: index * 1000,
        toMs: (index + 1) * 1000,
        complete,
    }));
}

function totalsInput(totals: number[], complete?: boolean[]): Input {
    return {
        months: monthsOf(complete ?? totals.map(() => true)),
        memberIds: [A],
        expenses: totals.flatMap((amountInCents, index) =>
            amountInCents === 0
                ? []
                : [{ id: `e${String(index)}`, paidBy: A, amountInCents, dateMs: index * 1000 + 1 }],
        ),
        shares: [],
    };
}

const base: Input = {
    months: monthsOf([true, true, true, false]),
    memberIds: [A, B, C],
    expenses: [
        { id: "e1", paidBy: A, amountInCents: 1000, dateMs: 10 },
        { id: "e2", paidBy: B, amountInCents: 3000, dateMs: 500 },
        { id: "e3", paidBy: A, amountInCents: 5000, dateMs: 2100 },
        { id: "e4", paidBy: A, amountInCents: 1, dateMs: 3500 },
    ],
    shares: [{ expenseId: "e2", userId: A, amountInCents: 1000 }],
};

void test("R3: la serie trae todos los meses, con ceros, promedio por gasto y variacion", () => {
    const { series } = analytics(base);
    assert.deepEqual(series, [
        {
            month: "2026-01",
            fromMs: 0,
            toMs: 1000,
            complete: true,
            expenseCount: 2,
            totalInCents: 4000,
            averageExpenseInCents: 2000,
            changePercent: null,
        },
        {
            month: "2026-02",
            fromMs: 1000,
            toMs: 2000,
            complete: true,
            expenseCount: 0,
            totalInCents: 0,
            averageExpenseInCents: 0,
            changePercent: -100,
        },
        {
            month: "2026-03",
            fromMs: 2000,
            toMs: 3000,
            complete: true,
            expenseCount: 1,
            totalInCents: 5000,
            averageExpenseInCents: 5000,
            changePercent: null,
        },
        {
            month: "2026-04",
            fromMs: 3000,
            toMs: 4000,
            complete: false,
            expenseCount: 1,
            totalInCents: 1,
            averageExpenseInCents: 1,
            changePercent: -99.98,
        },
    ]);
});

void test("R3: el promedio por gasto y la variacion se redondean con 2 decimales", () => {
    const { series } = analytics(totalsInput([300, 1000, 1001]));
    assert.equal(series[0].averageExpenseInCents, 300);
    assert.equal(series[1].changePercent, 233.33);
    assert.equal(series[2].changePercent, 0.1);
    const half = analytics({
        ...totalsInput([2]),
        expenses: [
            { id: "x", paidBy: A, amountInCents: 1, dateMs: 1 },
            { id: "y", paidBy: A, amountInCents: 2, dateMs: 2 },
        ],
    });
    assert.equal(half.series[0].averageExpenseInCents, 2);
});

void test("R4: resumen con meses completos, mediana impar, mayor y menor, y percentiles sobre toda la ventana", () => {
    const { summary } = analytics(base);
    assert.deepEqual(summary, {
        expenseCount: 4,
        totalInCents: 9001,
        monthsCounted: 3,
        averageMonthlyInCents: 3000,
        medianMonthlyInCents: 4000,
        highestMonth: { month: "2026-03", totalInCents: 5000 },
        lowestMonth: { month: "2026-02", totalInCents: 0 },
        expense: { averageInCents: 2250, p50InCents: 1000, p90InCents: 5000, maxInCents: 5000 },
    });
});

void test("R4: mediana par redondea el promedio de los centrales y el empate de mayor y menor elige el mes mas antiguo", () => {
    const { summary } = analytics(totalsInput([100, 201, 201, 100]));
    assert.equal(summary.medianMonthlyInCents, 151);
    assert.deepEqual(summary.highestMonth, { month: "2026-02", totalInCents: 201 });
    assert.deepEqual(summary.lowestMonth, { month: "2026-01", totalInCents: 100 });
    assert.equal(summary.averageMonthlyInCents, 151);
});

void test("R4: sin meses completos los promedios y extremos son null pero los percentiles siguen", () => {
    const { summary, trend } = analytics(totalsInput([700, 300], [false, false]));
    assert.equal(summary.monthsCounted, 0);
    assert.equal(summary.averageMonthlyInCents, null);
    assert.equal(summary.medianMonthlyInCents, null);
    assert.equal(summary.highestMonth, null);
    assert.equal(summary.lowestMonth, null);
    assert.deepEqual(summary.expense, { averageInCents: 500, p50InCents: 300, p90InCents: 700, maxInCents: 700 });
    assert.equal(trend.direction, "insufficient_data");
});

void test("R4: percentiles por rango mas cercano sobre diez importes", () => {
    const amounts = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const { summary } = analytics({
        months: monthsOf([true]),
        memberIds: [],
        expenses: [...amounts]
            .reverse()
            .map((amountInCents, index) => ({ id: `e${String(index)}`, paidBy: A, amountInCents, dateMs: 5 })),
        shares: [],
    });
    assert.equal(summary.expense.p50InCents, 50);
    assert.equal(summary.expense.p90InCents, 90);
    assert.equal(summary.expense.maxInCents, 100);
    assert.equal(summary.expense.averageInCents, 55);
});

void test("R1/R4: con cero gastos todo es cero, la serie sigue completa y los miembros aparecen", () => {
    const result = analytics({ months: monthsOf([true, true, true]), memberIds: [B, A], expenses: [], shares: [] });
    assert.equal(result.series.length, 3);
    assert.ok(result.series.every((row) => row.totalInCents === 0 && row.changePercent === null));
    assert.deepEqual(result.summary.expense, { averageInCents: 0, p50InCents: 0, p90InCents: 0, maxInCents: 0 });
    assert.equal(result.summary.averageMonthlyInCents, 0);
    assert.deepEqual(result.trend, {
        method: "linear-regression",
        points: 3,
        direction: "flat",
        slopeInCentsPerMonth: 0,
        slopePercentOfMean: null,
    });
    assert.deepEqual(
        result.members.map((member) => [
            member.userId,
            member.paidInCents,
            member.paidPercent,
            member.paidByMonthInCents,
        ]),
        [
            [A, 0, 0, [0, 0, 0]],
            [B, 0, 0, [0, 0, 0]],
        ],
    );
});

void test("R5: tendencia creciente con pendiente y porcentaje de la media", () => {
    assert.deepEqual(analytics(totalsInput([4000, 0, 5000])).trend, {
        method: "linear-regression",
        points: 3,
        direction: "up",
        slopeInCentsPerMonth: 500,
        slopePercentOfMean: 16.67,
    });
});

void test("R5: tendencia decreciente, plana y umbral exacto de 5%", () => {
    assert.deepEqual(analytics(totalsInput([300, 200, 100])).trend, {
        method: "linear-regression",
        points: 3,
        direction: "down",
        slopeInCentsPerMonth: -100,
        slopePercentOfMean: -50,
    });
    assert.equal(analytics(totalsInput([95, 100, 105])).trend.direction, "up");
    assert.equal(analytics(totalsInput([95, 100, 105])).trend.slopePercentOfMean, 5);
    assert.equal(analytics(totalsInput([105, 100, 95])).trend.direction, "down");
    const flat = analytics(totalsInput([100, 105, 110])).trend;
    assert.equal(flat.direction, "flat");
    assert.equal(flat.slopePercentOfMean, 4.76);
    assert.equal(analytics(totalsInput([100, 100, 100, 100])).trend.slopeInCentsPerMonth, 0);
});

void test("R5: con menos de 3 meses completos no hay tendencia y el mes en curso no cuenta", () => {
    for (const totals of [[100], [100, 200]]) {
        assert.deepEqual(analytics(totalsInput(totals)).trend, {
            method: "linear-regression",
            points: totals.length,
            direction: "insufficient_data",
            slopeInCentsPerMonth: null,
            slopePercentOfMean: null,
        });
    }
    const partial = analytics(totalsInput([100, 200, 300, 9999], [true, true, false, false])).trend;
    assert.equal(partial.points, 2);
    assert.equal(partial.direction, "insufficient_data");
});

void test("R5: media 0 con 3 puntos o mas es plana y sin porcentaje", () => {
    const { trend } = analytics(totalsInput([0, 0, 0, 0]));
    assert.equal(trend.direction, "flat");
    assert.equal(trend.slopePercentOfMean, null);
});

void test("R5: totales cercanos a 5e13 centavos con 13 meses dan la pendiente exacta", () => {
    const totals = Array.from({ length: 13 }, (_, index) => 10_000_000_000_000 + index * 3_000_000_000_000);
    assert.ok(totals[12] < 5e13);
    const { trend } = analytics(totalsInput(totals));
    assert.equal(trend.slopeInCentsPerMonth, 3_000_000_000_000);
    assert.equal(trend.direction, "up");
    assert.equal(trend.slopePercentOfMean, 10.71);
});

void test("R6: miembros con paid, owed (parte implicita del pagador), saldo, porcentajes y desglose mensual", () => {
    const { members } = analytics(base);
    assert.deepEqual(members, [
        {
            userId: A,
            paidInCents: 6001,
            owedInCents: 7001,
            balanceInCents: -1000,
            paidPercent: 66.67,
            owedPercent: 77.78,
            expenseCount: 3,
            averageMonthlyPaidInCents: 2000,
            paidByMonthInCents: [1000, 0, 5000, 1],
            owedByMonthInCents: [2000, 0, 5000, 1],
        },
        {
            userId: B,
            paidInCents: 3000,
            owedInCents: 2000,
            balanceInCents: 1000,
            paidPercent: 33.33,
            owedPercent: 22.22,
            expenseCount: 1,
            averageMonthlyPaidInCents: 1000,
            paidByMonthInCents: [3000, 0, 0, 0],
            owedByMonthInCents: [2000, 0, 0, 0],
        },
        {
            userId: C,
            paidInCents: 0,
            owedInCents: 0,
            balanceInCents: 0,
            paidPercent: 0,
            owedPercent: 0,
            expenseCount: 0,
            averageMonthlyPaidInCents: 0,
            paidByMonthInCents: [0, 0, 0, 0],
            owedByMonthInCents: [0, 0, 0, 0],
        },
    ]);
    assert.equal(
        members.reduce((total, member) => total + member.paidInCents, 0),
        9001,
    );
    assert.equal(
        members.reduce((total, member) => total + member.owedInCents, 0),
        9001,
    );
    for (const member of members) {
        assert.equal(
            member.paidByMonthInCents.reduce((a, b) => a + b, 0),
            member.paidInCents,
        );
    }
});

void test("R6: un ex miembro con gastos aparece y averageMonthlyPaid es null sin meses completos", () => {
    const input: Input = {
        months: monthsOf([false]),
        memberIds: [A],
        expenses: [{ id: "e1", paidBy: X, amountInCents: 900, dateMs: 5 }],
        shares: [{ expenseId: "e1", userId: A, amountInCents: 900 }],
    };
    const { members } = analytics(input);
    assert.deepEqual(
        members.map((member) => [
            member.userId,
            member.paidInCents,
            member.owedInCents,
            member.averageMonthlyPaidInCents,
        ]),
        [
            [X, 900, 0, null],
            [A, 0, 900, null],
        ],
    );
});

void test("R6: una participacion de un gasto fuera de la lectura o de la ventana se ignora", () => {
    const input: Input = {
        months: monthsOf([true]),
        memberIds: [A],
        expenses: [
            { id: "e1", paidBy: A, amountInCents: 500, dateMs: 5 },
            { id: "fuera", paidBy: A, amountInCents: 700, dateMs: 5000 },
        ],
        shares: [
            { expenseId: "huerfana", userId: B, amountInCents: 100 },
            { expenseId: "fuera", userId: B, amountInCents: 100 },
        ],
    };
    const result = analytics(input);
    assert.equal(result.summary.totalInCents, 500);
    assert.deepEqual(
        result.members.map((member) => member.userId),
        [A],
    );
});

void test("R6: orden por pagado descendente y userId ascendente", () => {
    const { members } = analytics({
        months: monthsOf([true]),
        memberIds: [C, B, A],
        expenses: [{ id: "e", paidBy: C, amountInCents: 10, dateMs: 1 }],
        shares: [],
    });
    assert.deepEqual(
        members.map((member) => member.userId),
        [C, A, B],
    );
});

void test("R8: el resultado no depende del orden de gastos, participaciones ni miembros", () => {
    const reversed: Input = {
        months: base.months,
        memberIds: [...base.memberIds].reverse(),
        expenses: [...base.expenses].reverse(),
        shares: [...base.shares].reverse(),
    };
    assert.deepEqual(analytics(reversed), analytics(base));
});

void test("R8: el resultado es serializable sin perdida y sin -0", () => {
    const result = analytics(base);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    const tiny = analytics(totalsInput([1_000_000, 999_999, 999_999]));
    assert.ok(!Object.is(tiny.series[1].changePercent, -0));
    assert.equal(tiny.series[1].changePercent, 0);
});
