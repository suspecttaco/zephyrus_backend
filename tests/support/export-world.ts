import type { ComputeInput, ComputeOutput, ComputePool, ComputeTaskName } from "../../src/application/compute-pool.js";
import type { ExecutiveReportData } from "../../src/application/executive-report-data.js";
import { GetAnalyticsReport } from "../../src/application/use-cases/reports/get-analytics-report.js";
import { GetBalanceReport } from "../../src/application/use-cases/reports/get-balance-report.js";
import { GetBudgetReport } from "../../src/application/use-cases/reports/get-budget-report.js";
import { GetDistributionReport } from "../../src/application/use-cases/reports/get-distribution-report.js";
import { ExportExecutiveReport } from "../../src/application/use-cases/reports/export-executive-report.js";
import type { ExportExecutiveReportDependencies } from "../../src/application/use-cases/reports/export-executive-report.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { counting } from "./counting-repositories.js";
import { addAccount, addBudget, addExpense, addShare } from "./report-facts.js";
import { NOW } from "./reports-world.js";
import type { ReportsWorld } from "./reports-world.js";
import { categoryResolver } from "./category-resolver.js";

export interface RecordingPool extends ComputePool {
    exports: { task: ComputeTaskName; payload: ExecutiveReportData }[];
    runs: ComputeTaskName[];
}

export function recordingPool(inner: ComputePool, failExports?: Error): RecordingPool {
    const exports: RecordingPool["exports"] = [];
    const runs: ComputeTaskName[] = [];
    return {
        exports,
        runs,
        driver: inner.driver,
        stats: () => inner.stats(),
        close: () => inner.close(),
        run<N extends ComputeTaskName>(task: N, payload: ComputeInput<N>): Promise<ComputeOutput<N>> {
            runs.push(task);
            if (task.startsWith("reports.export-")) {
                exports.push({ task, payload: payload as ExecutiveReportData });
                if (failExports) return Promise.reject(failExports);
            }
            return inner.run(task, payload);
        },
    };
}

export function exporterFor(
    w: ReportsWorld,
    pool: ComputePool,
    overrides: Partial<ExportExecutiveReportDependencies> = {},
): ExportExecutiveReport {
    return new ExportExecutiveReport({
        groups: w.repos.groupRepository,
        memberships: w.repos.groupMembershipRepository,
        users: w.repos.userRepository,
        balance: w.balance,
        distribution: w.distribution,
        budget: w.budget,
        analytics: w.analytics,
        computePool: pool,
        now: () => NOW,
        ...overrides,
    });
}

export async function seedExportData(w: ReportsWorld): Promise<void> {
    const first = await addExpense(w.repos, { amountInCents: 3000, date: new Date("2026-11-10T12:00:00Z") });
    await addShare(w.repos, first.id, DEMO_USER_ID, 1000);
    await addShare(w.repos, first.id, OTHER_USER_ID, 2000);
    await addExpense(w.repos, { amountInCents: 1200, paidBy: OTHER_USER_ID, date: new Date("2026-10-05T12:00:00Z") });
    await addBudget(w.repos, { limitAmountInCents: 2500 });
    await w.owes(OTHER_USER_ID, DEMO_USER_ID, 2500);
    await addAccount(w.repos, { userId: DEMO_USER_ID, name: "Cuenta Privada Secreta", balanceInCents: 987654 });
}

// Los mismos casos de uso del mundo de pruebas, pero sobre repositorios que cuentan sus lecturas.
export function countedReports(w: ReportsWorld, computePool: ComputePool) {
    const accounts = counting(w.repos.accountRepository);
    const reportData = counting(w.repos.reportDataRepository);
    const shared = {
        groups: w.repos.groupRepository,
        memberships: w.repos.groupMembershipRepository,
        reportData: reportData.repo,
        computePool,
    };
    return {
        accounts,
        reportData,
        balance: new GetBalanceReport({
            ...shared,
            crossBalances: w.repos.crossBalanceRepository,
            accounts: accounts.repo,
            installments: w.repos.installmentPurchaseRepository,
            now: () => NOW,
        }),
        distribution: new GetDistributionReport({
            ...shared,
            accounts: accounts.repo,
            categories: categoryResolver(w.repos),
        }),
        budget: new GetBudgetReport({
            ...shared,
            budgets: w.repos.budgetRepository,
            categories: categoryResolver(w.repos),
        }),
        analytics: new GetAnalyticsReport({ ...shared, crossBalances: w.repos.crossBalanceRepository, now: () => NOW }),
    };
}
