import type { ComputeOutput } from "./compute-pool.js";

type Analytics = ComputeOutput<"reports.household-analytics">;

export type AnalyticsSummary = Analytics["summary"];
export type AnalyticsTrend = Analytics["trend"];
export type AnalyticsMember = Analytics["members"][number];
export type AnalyticsDebts = ComputeOutput<"reports.simplified-debts">;

// Datos planos y serializables del reporte ejecutivo: cruzan el hilo del pool por clonado estructurado.
export interface ExecutiveReportData {
    group: { name: string };
    generatedAtMs: number;
    timeZone: string;
    period: { fromMs: number; toMs: number };
    memberNames: { userId: string; name: string | null }[];
    balance: {
        expenseCount: number;
        expensesInCents: number;
        totalOwedInCents: number;
        members: { userId: string; netInCents: number }[];
    };
    distribution: {
        expenseCount: number;
        totalInCents: number;
        byCategory: {
            categoryId: string;
            categoryName: string;
            count: number;
            totalInCents: number;
            percent: number;
        }[];
        byPerson: { userId: string; paidInCents: number; owedInCents: number }[];
    };
    budget: {
        rows: {
            budgetId: string;
            categoryName: string;
            periodStartMs: number;
            periodEndMs: number;
            limitInCents: number;
            consumedInCents: number;
            remainingInCents: number;
            deviationInCents: number;
            usedPercent: number;
            exceeded: boolean;
        }[];
        unbudgeted: { categoryName: string; spentInCents: number }[];
        totals: {
            limitInCents: number;
            consumedInCents: number;
            deviationInCents: number;
            usedPercent: number | null;
        };
    };
    analytics: {
        series: {
            month: string;
            fromMs: number;
            toMs: number;
            complete: boolean;
            expenseCount: number;
            totalInCents: number;
            averageExpenseInCents: number;
            changePercent: number | null;
        }[];
        summary: AnalyticsSummary;
        trend: AnalyticsTrend;
        members: AnalyticsMember[];
        debts: AnalyticsDebts;
    };
}
