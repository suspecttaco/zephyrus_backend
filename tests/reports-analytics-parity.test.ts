import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ComputeInput, ComputeOutput } from "../src/application/compute-pool.js";
import { simplifyDebts } from "../src/application/debt-simplification.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";

const inline = new InlineComputePool();
const workers = new WorkerPoolComputePool({
    driver: "workerpool",
    minWorkers: 0,
    maxWorkers: 2,
    queueMax: 20,
    taskTimeoutMs: 60_000,
    shutdownTimeoutMs: 1000,
});
after(async () => {
    await inline.close();
    await workers.close();
});

type AnalyticsInput = ComputeInput<"reports.household-analytics">;
type AnalyticsOutput = ComputeOutput<"reports.household-analytics">;

const MONTH_MS = 1_000_000;

function analyticsInput(size: number, completeFlags: boolean[]): AnalyticsInput {
    const people = Array.from({ length: 7 }, () => randomUUID());
    const expenses = Array.from({ length: size }, (_, index) => ({
        id: `e${String(index)}`,
        paidBy: people[(index * 5) % people.length],
        amountInCents: 100 + ((index * 37) % 5000) + (index % 11 === 0 ? 40_000 : 0),
        dateMs: (index * 7919) % (completeFlags.length * MONTH_MS),
    }));
    return {
        months: completeFlags.map((complete, index) => ({
            month: `m${String(index).padStart(2, "0")}`,
            fromMs: index * MONTH_MS,
            toMs: (index + 1) * MONTH_MS,
            complete,
        })),
        memberIds: [...people.slice(0, 5), randomUUID()],
        expenses,
        shares: expenses.flatMap((expense, index) =>
            index % 3 === 0
                ? []
                : [
                      { expenseId: expense.id, userId: people[(index + 1) % people.length], amountInCents: 50 },
                      { expenseId: expense.id, userId: people[(index + 2) % people.length], amountInCents: 30 },
                  ],
        ),
    };
}

// Implementación ingenua y independiente: bucles anidados, sin reutilizar la tarea ni sus helpers.
function reference(input: AnalyticsInput): AnalyticsOutput {
    const round = (value: number) => Math.floor(value + 0.5);
    const round2 = (value: number) => Math.floor(value * 100 + 0.5) / 100;
    const monthOf = (dateMs: number) => input.months.findIndex((m) => dateMs >= m.fromMs && dateMs < m.toMs);
    const inWindow = input.expenses.filter((expense) => monthOf(expense.dateMs) >= 0);
    const sharesOf = new Map<string, AnalyticsInput["shares"]>();
    for (const share of input.shares) sharesOf.set(share.expenseId, [...(sharesOf.get(share.expenseId) ?? []), share]);
    const people = new Set<string>(input.memberIds);
    for (const expense of inWindow) people.add(expense.paidBy);
    for (const expense of inWindow) for (const share of sharesOf.get(expense.id) ?? []) people.add(share.userId);
    const paid = new Map<string, number[]>();
    const owed = new Map<string, number[]>();
    for (const person of people) {
        paid.set(
            person,
            input.months.map(() => 0),
        );
        owed.set(
            person,
            input.months.map(() => 0),
        );
    }
    const totals = input.months.map(() => 0);
    const counts = input.months.map(() => 0);
    const payerCounts = new Map<string, number>();
    for (const expense of inWindow) {
        const month = monthOf(expense.dateMs);
        totals[month] += expense.amountInCents;
        counts[month] += 1;
        payerCounts.set(expense.paidBy, (payerCounts.get(expense.paidBy) ?? 0) + 1);
        const payerPaid = paid.get(expense.paidBy);
        if (payerPaid) payerPaid[month] += expense.amountInCents;
        let assigned = 0;
        for (const share of sharesOf.get(expense.id) ?? []) {
            assigned += share.amountInCents;
            const personOwed = owed.get(share.userId);
            if (personOwed) personOwed[month] += share.amountInCents;
        }
        const payerOwed = owed.get(expense.paidBy);
        if (payerOwed) payerOwed[month] += Math.max(0, expense.amountInCents - assigned);
    }
    const series = input.months.map((month, index) => ({
        month: month.month,
        fromMs: month.fromMs,
        toMs: month.toMs,
        complete: month.complete,
        expenseCount: counts[index],
        totalInCents: totals[index],
        averageExpenseInCents: counts[index] === 0 ? 0 : round(totals[index] / counts[index]),
        changePercent:
            index === 0 || totals[index - 1] === 0
                ? null
                : round2(((totals[index] - totals[index - 1]) / totals[index - 1]) * 100),
    }));
    const complete = series.filter((row) => row.complete);
    const completeTotals = complete.map((row) => row.totalInCents);
    const sorted = [...completeTotals].sort((a, b) => a - b);
    const amounts = inWindow.map((expense) => expense.amountInCents).sort((a, b) => a - b);
    const total = totals.reduce((a, b) => a + b, 0);
    const pick = (percentile: number) => amounts[Math.ceil((amounts.length * percentile) / 100) - 1];
    let highest: { month: string; totalInCents: number } | null = null;
    let lowest: { month: string; totalInCents: number } | null = null;
    for (const row of complete) {
        if (highest === null || row.totalInCents > highest.totalInCents)
            highest = { month: row.month, totalInCents: row.totalInCents };
        if (lowest === null || row.totalInCents < lowest.totalInCents)
            lowest = { month: row.month, totalInCents: row.totalInCents };
    }
    const n = completeTotals.length;
    let trend: AnalyticsOutput["trend"] = {
        method: "linear-regression",
        points: n,
        direction: "insufficient_data",
        slopeInCentsPerMonth: null,
        slopePercentOfMean: null,
    };
    if (n >= 3) {
        const xs = completeTotals.map((_, x) => BigInt(x));
        const ys = completeTotals.map((y) => BigInt(y));
        const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
        const num = BigInt(n) * sum(xs.map((x, i) => x * ys[i])) - sum(xs) * sum(ys);
        const den = BigInt(n) * sum(xs.map((x) => x * x)) - sum(xs) * sum(xs);
        const slope = Number(num) / Number(den);
        const mean = Number(sum(ys)) / n;
        const percent = mean === 0 ? null : round2((slope / mean) * 100);
        trend = {
            method: "linear-regression",
            points: n,
            direction: percent === null ? "flat" : percent >= 5 ? "up" : percent <= -5 ? "down" : "flat",
            slopeInCentsPerMonth: round(slope),
            slopePercentOfMean: percent,
        };
    }
    const members = [...people]
        .map((userId) => {
            const p = paid.get(userId) ?? [];
            const o = owed.get(userId) ?? [];
            const paidTotal = p.reduce((a, b) => a + b, 0);
            const owedTotal = o.reduce((a, b) => a + b, 0);
            const paidComplete = p.filter((_, index) => input.months[index].complete).reduce((a, b) => a + b, 0);
            return {
                userId,
                paidInCents: paidTotal,
                owedInCents: owedTotal,
                balanceInCents: paidTotal - owedTotal,
                paidPercent: total === 0 ? 0 : round2((paidTotal * 100) / total),
                owedPercent: total === 0 ? 0 : round2((owedTotal * 100) / total),
                expenseCount: payerCounts.get(userId) ?? 0,
                averageMonthlyPaidInCents: n === 0 ? null : round(paidComplete / n),
                paidByMonthInCents: p,
                owedByMonthInCents: o,
            };
        })
        .sort((a, b) => b.paidInCents - a.paidInCents || (a.userId < b.userId ? -1 : 1));
    return {
        series,
        summary: {
            expenseCount: counts.reduce((a, b) => a + b, 0),
            totalInCents: total,
            monthsCounted: n,
            averageMonthlyInCents: n === 0 ? null : round(completeTotals.reduce((a, b) => a + b, 0) / n),
            medianMonthlyInCents:
                n === 0 ? null : n % 2 === 1 ? sorted[(n - 1) / 2] : round((sorted[n / 2 - 1] + sorted[n / 2]) / 2),
            highestMonth: highest,
            lowestMonth: lowest,
            expense:
                amounts.length === 0
                    ? { averageInCents: 0, p50InCents: 0, p90InCents: 0, maxInCents: 0 }
                    : {
                          averageInCents: round(total / amounts.length),
                          p50InCents: pick(50),
                          p90InCents: pick(90),
                          maxInCents: amounts[amounts.length - 1],
                      },
        },
        trend,
        members,
    };
}

async function threeWay(input: AnalyticsInput): Promise<void> {
    const viaInline = await inline.run("reports.household-analytics", input);
    const viaWorker = await workers.run("reports.household-analytics", input);
    assert.deepEqual(viaWorker, viaInline);
    assert.deepEqual(viaInline, reference(input));
}

void test("R8: household-analytics da lo mismo con inline, workerpool y la referencia ingenua", async () => {
    await threeWay(analyticsInput(60, [true, true, true, true, false]));
    await threeWay(analyticsInput(500, [true, true, false, true, true, true, true, false]));
    await threeWay(analyticsInput(0, [true, true, true]));
    await threeWay(analyticsInput(40, [false, false]));
});

void test("R8: la paridad se mantiene con 20 000 gastos y 13 meses", async () => {
    await threeWay(
        analyticsInput(
            20_000,
            Array.from({ length: 13 }, (_, index) => index !== 0 && index !== 12),
        ),
    );
});

void test("R8: simplified-debts da lo mismo con inline, workerpool y simplifyDebts directo", async () => {
    const people = Array.from({ length: 40 }, () => randomUUID());
    const raw = people.map((userId, index) => ({ userId, netInCents: ((index * 7919) % 2001) - 1000 }));
    const rest = raw.reduce((total, item) => total + item.netInCents, 0);
    const nets = [...raw.slice(0, -1), { ...raw[raw.length - 1], netInCents: raw[raw.length - 1].netInCents - rest }];
    const viaInline = await inline.run("reports.simplified-debts", { nets });
    assert.deepEqual(await workers.run("reports.simplified-debts", { nets }), viaInline);
    const sorted = [...nets].sort((a, b) => (a.userId < b.userId ? -1 : 1));
    const direct = simplifyDebts(sorted.map(({ userId, netInCents }) => ({ userId, net: netInCents })));
    assert.equal(viaInline.edges.length, direct.length);
    assert.equal(
        viaInline.totalTransferInCents,
        direct.reduce((total, edge) => total + edge.amountInCents, 0),
    );
});

void test("R8: la respuesta HTTP completa es identica con InlineComputePool y con WorkerPoolComputePool", async () => {
    const bodies: string[] = [];
    for (const pool of [new InlineComputePool(), workers]) {
        const ids = { ana: "", beto: "", lector: "" };
        await withEntities(
            async (app) => {
                const w = await reportsHttpWorld(app);
                ids.ana = w.ana.user.id;
                for (let index = 0; index < 120; index += 1) {
                    await w.spend({
                        paidBy: index % 2 === 0 ? w.ana : w.beto,
                        amountInCents: 500 + index * 13,
                        date: new Date(Date.UTC(2026, 5 + (index % 6), 1 + (index % 25), 15)),
                        shares: index % 3 === 0 ? [[w.beto, 100 + index]] : [],
                    });
                }
                await w.owes(w.beto, w.ana, 3300);
                await w.owes(w.lector, w.ana, 400);
                const reply = await w.get("analitica", w.ana, "");
                assert.equal(reply.status, 200);
                const data = reply.body.data as Body;
                // Los ids de usuario cambian entre mundos: se normalizan por orden de aparicion estable.
                bodies.push(
                    JSON.stringify(data, (key, value: unknown) =>
                        key === "groupId" || key === "userId" || key === "debtorId" || key === "creditorId"
                            ? idLabel(String(value), w)
                            : value,
                    ),
                );
            },
            { now: () => new Date("2026-11-24T18:00:00Z"), computePool: pool },
        );
    }
    assert.equal(bodies[0], bodies[1]);
    assert.ok(bodies[0].includes('"expenseCount":120'));
});

function idLabel(id: string, w: Awaited<ReturnType<typeof reportsHttpWorld>>): string {
    const names: [string, string][] = [
        [w.group.id, "grupo"],
        [w.ana.user.id, "ana"],
        [w.beto.user.id, "beto"],
        [w.lector.user.id, "lector"],
    ];
    return names.find(([value]) => value === id)?.[1] ?? id;
}
