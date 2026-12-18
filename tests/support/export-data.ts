import type { ExecutiveReportData } from "../../src/application/executive-report-data.js";

export const ANA = "11111111-1111-4111-8111-111111111111";
export const BETO = "22222222-2222-4222-8222-222222222222";
export const EX = "33333333-3333-4333-8333-333333333333";

export const FROM_MS = Date.parse("2026-06-01T06:00:00Z");
export const TO_MS = Date.parse("2026-12-01T06:00:00Z");
export const GENERATED_MS = Date.parse("2026-11-25T19:45:00Z");

export function emptyData(): ExecutiveReportData {
    return {
        group: { name: "Casa" },
        generatedAtMs: GENERATED_MS,
        timeZone: "America/Mexico_City",
        period: { fromMs: FROM_MS, toMs: TO_MS },
        memberNames: [],
        balance: { expenseCount: 0, expensesInCents: 0, totalOwedInCents: 0, members: [] },
        distribution: { expenseCount: 0, totalInCents: 0, byCategory: [], byPerson: [] },
        budget: {
            rows: [],
            unbudgeted: [],
            totals: { limitInCents: 0, consumedInCents: 0, deviationInCents: 0, usedPercent: null },
        },
        analytics: {
            series: [],
            summary: {
                expenseCount: 0,
                totalInCents: 0,
                monthsCounted: 0,
                averageMonthlyInCents: null,
                medianMonthlyInCents: null,
                highestMonth: null,
                lowestMonth: null,
                expense: { averageInCents: 0, p50InCents: 0, p90InCents: 0, maxInCents: 0 },
            },
            trend: {
                method: "linear-regression",
                points: 0,
                direction: "insufficient_data",
                slopeInCentsPerMonth: null,
                slopePercentOfMean: null,
            },
            members: [],
            debts: { nodes: [], edges: [], totalTransferInCents: 0, transferCount: 0, settled: true },
        },
    };
}

export function sampleData(): ExecutiveReportData {
    const series = [
        ["2026-09", Date.parse("2026-09-01T06:00:00Z"), Date.parse("2026-10-01T06:00:00Z"), true, 1, 300000, null],
        ["2026-10", Date.parse("2026-10-01T06:00:00Z"), Date.parse("2026-11-01T06:00:00Z"), true, 1, 120050, -59.98],
        ["2026-11", Date.parse("2026-11-01T06:00:00Z"), TO_MS, false, 2, 50099, -58.27],
    ] as const;
    return {
        group: { name: "Casa Ñandú" },
        generatedAtMs: GENERATED_MS,
        timeZone: "America/Mexico_City",
        period: { fromMs: FROM_MS, toMs: TO_MS },
        memberNames: [
            { userId: ANA, name: "Ana Pérez" },
            { userId: BETO, name: "Beto Núñez" },
            { userId: EX, name: null },
        ],
        balance: {
            expenseCount: 4,
            expensesInCents: 470149,
            totalOwedInCents: 250000,
            members: [
                { userId: ANA, netInCents: 250000 },
                { userId: BETO, netInCents: -250000 },
                { userId: EX, netInCents: 0 },
            ],
        },
        distribution: {
            expenseCount: 4,
            totalInCents: 470149,
            byCategory: [
                { categoryId: "c1", categoryName: "Comida", count: 3, totalInCents: 400000, percent: 85.08 },
                { categoryId: "c2", categoryName: "Transporte", count: 1, totalInCents: 70149, percent: 14.92 },
            ],
            byPerson: [
                { userId: ANA, paidInCents: 350149, owedInCents: 100000 },
                { userId: BETO, paidInCents: 120000, owedInCents: 370149 },
            ],
        },
        budget: {
            rows: [
                {
                    budgetId: "b1",
                    categoryName: "Comida",
                    periodStartMs: Date.parse("2026-11-01T06:00:00Z"),
                    periodEndMs: TO_MS,
                    limitInCents: 300000,
                    consumedInCents: 350000,
                    remainingInCents: -50000,
                    deviationInCents: 50000,
                    usedPercent: 116.67,
                    exceeded: true,
                },
            ],
            unbudgeted: [{ categoryName: "Transporte", spentInCents: 70149 }],
            totals: { limitInCents: 300000, consumedInCents: 350000, deviationInCents: 50000, usedPercent: 116.67 },
        },
        analytics: {
            series: series.map(([month, fromMs, toMs, complete, expenseCount, totalInCents, changePercent]) => ({
                month,
                fromMs,
                toMs,
                complete,
                expenseCount,
                totalInCents,
                averageExpenseInCents: Math.round(totalInCents / expenseCount),
                changePercent,
            })),
            summary: {
                expenseCount: 4,
                totalInCents: 470149,
                monthsCounted: 2,
                averageMonthlyInCents: 210025,
                medianMonthlyInCents: 210025,
                highestMonth: { month: "2026-09", totalInCents: 300000 },
                lowestMonth: { month: "2026-10", totalInCents: 120050 },
                expense: { averageInCents: 117537, p50InCents: 120050, p90InCents: 300000, maxInCents: 300000 },
            },
            trend: {
                method: "linear-regression",
                points: 2,
                direction: "insufficient_data",
                slopeInCentsPerMonth: null,
                slopePercentOfMean: null,
            },
            members: [
                {
                    userId: ANA,
                    paidInCents: 350149,
                    owedInCents: 100000,
                    balanceInCents: 250149,
                    paidPercent: 74.47,
                    owedPercent: 21.27,
                    expenseCount: 3,
                    averageMonthlyPaidInCents: 175075,
                    paidByMonthInCents: [300000, 0, 50149],
                    owedByMonthInCents: [100000, 0, 0],
                },
                {
                    userId: BETO,
                    paidInCents: 120000,
                    owedInCents: 370149,
                    balanceInCents: -250149,
                    paidPercent: 25.53,
                    owedPercent: 78.73,
                    expenseCount: 1,
                    averageMonthlyPaidInCents: 60000,
                    paidByMonthInCents: [0, 120050, 0],
                    owedByMonthInCents: [200000, 120050, 50099],
                },
            ],
            debts: {
                nodes: [
                    { userId: ANA, netInCents: 250000 },
                    { userId: BETO, netInCents: -250000 },
                ],
                edges: [{ debtorId: BETO, creditorId: ANA, amountInCents: 250000 }],
                totalTransferInCents: 250000,
                transferCount: 1,
                settled: false,
            },
        },
    };
}

export function bigData(rows: number): ExecutiveReportData {
    const data = sampleData();
    data.distribution.byCategory = Array.from({ length: rows }, (_, index) => ({
        categoryId: `cat-${String(index)}`,
        categoryName: `Categoría ${String(index)}`,
        count: index + 1,
        totalInCents: (index + 1) * 137,
        percent: 0.02,
    }));
    return data;
}
