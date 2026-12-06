import type { ExecutiveReportData } from "./executive-report-data.js";

export interface ComputeTaskCatalog {
    "diagnostic.cpu-burn": { input: { iterations: number }; output: { checksum: number } };
    "diagnostic.echo": { input: { value: unknown }; output: { value: unknown } };
    "diagnostic.thread-id": { input: Record<string, never>; output: { threadId: number } };
    "diagnostic.fail": { input: { message: string }; output: never };
    "reports.household-balance": {
        input: { expenses: { amountInCents: number }[]; nets: { userId: string; netInCents: number }[] };
        output: {
            period: { expenseCount: number; expensesInCents: number };
            members: { userId: string; netInCents: number }[];
            totalOwedInCents: number;
        };
    };
    "reports.personal-balance": {
        input: {
            accounts: {
                id: string;
                name: string;
                type: "DEBIT" | "CREDIT" | "CASH";
                balanceInCents: number;
                creditLimitInCents: number | null;
                installmentReservedInCents: number;
            }[];
            installmentDebtInCents: number;
        };
        output: {
            accounts: {
                id: string;
                name: string;
                type: "DEBIT" | "CREDIT" | "CASH";
                balanceInCents: number;
                creditLimitInCents: number | null;
                installmentReservedInCents: number;
                usedCreditInCents: number | null;
                balanceInFavorInCents: number | null;
                availableCreditInCents: number | null;
            }[];
            assetsInCents: number;
            creditUsedInCents: number;
            creditBalanceInFavorInCents: number;
            creditLimitInCents: number;
            availableCreditInCents: number;
            creditUtilizationPercent: number | null;
            installmentDebtInCents: number;
            netWorthInCents: number;
        };
    };
    "reports.household-distribution": {
        input: {
            expenses: { id: string; categoryId: string; paidBy: string; amountInCents: number }[];
            shares: { expenseId: string; userId: string; amountInCents: number }[];
        };
        output: {
            expenseCount: number;
            totalInCents: number;
            byCategory: { categoryId: string; count: number; totalInCents: number; percent: number }[];
            byPerson: { userId: string; paidInCents: number; owedInCents: number }[];
        };
    };
    "reports.personal-distribution": {
        input: {
            accounts: { id: string; name: string }[];
            movements: { accountId: string; category: string | null; amountInCents: number }[];
        };
        output: {
            totalInCents: number;
            byAccount: { accountId: string; name: string; totalInCents: number; percent: number }[];
            byCategory: { category: string; totalInCents: number; percent: number }[];
        };
    };
    "reports.budget-vs-actual": {
        input: {
            window: { fromMs: number; toMs: number };
            budgets: { budgetId: string; categoryId: string; limitInCents: number; fromMs: number; toMs: number }[];
            expenses: { categoryId: string; amountInCents: number; dateMs: number }[];
        };
        output: {
            rows: {
                budgetId: string;
                categoryId: string;
                limitInCents: number;
                consumedInCents: number;
                remainingInCents: number;
                deviationInCents: number;
                usedPercent: number;
                exceeded: boolean;
            }[];
            unbudgeted: { categoryId: string; spentInCents: number }[];
            totals: {
                limitInCents: number;
                consumedInCents: number;
                deviationInCents: number;
                usedPercent: number | null;
            };
        };
    };
    "reports.household-analytics": {
        input: {
            months: { month: string; fromMs: number; toMs: number; complete: boolean }[];
            memberIds: string[];
            expenses: { id: string; paidBy: string; amountInCents: number; dateMs: number }[];
            shares: { expenseId: string; userId: string; amountInCents: number }[];
        };
        output: {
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
            summary: {
                expenseCount: number;
                totalInCents: number;
                monthsCounted: number;
                averageMonthlyInCents: number | null;
                medianMonthlyInCents: number | null;
                highestMonth: { month: string; totalInCents: number } | null;
                lowestMonth: { month: string; totalInCents: number } | null;
                expense: { averageInCents: number; p50InCents: number; p90InCents: number; maxInCents: number };
            };
            trend: {
                method: "linear-regression";
                points: number;
                direction: "up" | "down" | "flat" | "insufficient_data";
                slopeInCentsPerMonth: number | null;
                slopePercentOfMean: number | null;
            };
            members: {
                userId: string;
                paidInCents: number;
                owedInCents: number;
                balanceInCents: number;
                paidPercent: number;
                owedPercent: number;
                expenseCount: number;
                averageMonthlyPaidInCents: number | null;
                paidByMonthInCents: number[];
                owedByMonthInCents: number[];
            }[];
        };
    };
    "reports.simplified-debts": {
        input: { nets: { userId: string; netInCents: number }[] };
        output: {
            nodes: { userId: string; netInCents: number }[];
            edges: { debtorId: string; creditorId: string; amountInCents: number }[];
            totalTransferInCents: number;
            transferCount: number;
            settled: boolean;
        };
    };
    "reports.export-xlsx": { input: ExecutiveReportData; output: { bytes: Uint8Array } };
    "reports.export-pdf": { input: ExecutiveReportData; output: { bytes: Uint8Array } };
    "reports.export-csv": { input: ExecutiveReportData; output: { bytes: Uint8Array } };
}

export type ComputeTaskName = keyof ComputeTaskCatalog;

export type ComputeInput<N extends ComputeTaskName> = ComputeTaskCatalog[N]["input"];

export type ComputeOutput<N extends ComputeTaskName> = ComputeTaskCatalog[N]["output"];

export type ComputeDriver = "workerpool" | "inline";

export interface ComputeRunOptions {
    timeoutMs?: number;
}

export interface ComputePoolStats {
    driver: ComputeDriver;
    totalWorkers: number;
    busyWorkers: number;
    idleWorkers: number;
    pendingTasks: number;
    activeTasks: number;
}

// Payload y resultado cruzan el hilo por clonado estructurado: solo datos planos, nunca Money, Email ni clases.
export interface ComputePool {
    readonly driver: ComputeDriver;
    run<N extends ComputeTaskName>(
        task: N,
        payload: ComputeInput<N>,
        options?: ComputeRunOptions,
    ): Promise<ComputeOutput<N>>;
    stats(): ComputePoolStats;
    close(): Promise<void>;
}
