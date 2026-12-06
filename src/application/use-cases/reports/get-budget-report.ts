import type { Budget } from "../../../domain/entities/budget.js";
import type { IBudgetRepository } from "../../../domain/repositories/budget-repository.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IReportDataRepository } from "../../../domain/repositories/report-data-repository.js";
import type { ComputePool, ComputeOutput } from "../../compute-pool.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { passThroughReportCache } from "../../report-cache.js";
import type { ReportCache } from "../../report-cache.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";
import type { ReportPeriod } from "../../report-period.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { BudgetReport } from "./report-types.js";
import { assertWithinFactLimit, categoryNames, factLimit } from "./report-support.js";

const BUDGET_PAGE_SIZE = 200;

export interface GetBudgetReportDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    reportData: IReportDataRepository;
    budgets: IBudgetRepository;
    categories: IExpenseCategoryRepository;
    computePool: ComputePool;
    reportCache?: ReportCache;
    maxFacts?: number;
}

type BudgetCore = Omit<ComputeOutput<"reports.budget-vs-actual">, "rows"> & {
    rows: (ComputeOutput<"reports.budget-vs-actual">["rows"][number] & {
        periodStartMs: number;
        periodEndMs: number;
    })[];
};

export class GetBudgetReport {
    private readonly reportCache: ReportCache;
    private readonly maxFacts: number;

    constructor(private readonly deps: GetBudgetReportDependencies) {
        this.reportCache = deps.reportCache ?? passThroughReportCache;
        this.maxFacts = deps.maxFacts ?? MAX_REPORT_FACTS;
    }

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<BudgetReport> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        const core = await this.reportCache.read({ groupId: group.id, report: "budget", period: input.period }, () =>
            this.compute(group.id, input.period),
        );
        const names = await categoryNames(this.deps.categories, [
            ...core.rows.map((row) => row.categoryId),
            ...core.unbudgeted.map((row) => row.categoryId),
        ]);
        const nameOf = (categoryId: string): string => names.get(categoryId) ?? "";
        return {
            groupId: group.id,
            period: { from: input.period.from, to: input.period.to },
            rows: core.rows.map(({ periodStartMs, periodEndMs, ...row }) => ({
                ...row,
                categoryName: nameOf(row.categoryId),
                periodStart: new Date(periodStartMs),
                periodEnd: new Date(periodEndMs),
            })),
            unbudgeted: core.unbudgeted.map((row) => ({ ...row, categoryName: nameOf(row.categoryId) })),
            totals: core.totals,
        };
    }

    private async compute(groupId: string, period: ReportPeriod): Promise<BudgetCore> {
        const budgets = await this.overlappingBudgets(groupId, period);
        // El consumo usa el periodo propio de cada presupuesto, así que los hechos cubren la unión con el filtro.
        const from = new Date(
            Math.min(period.from.getTime(), ...budgets.map((budget) => budget.periodStart.getTime())),
        );
        const to = new Date(Math.max(period.to.getTime(), ...budgets.map((budget) => budget.periodEnd.getTime())));
        const expenses = await this.deps.reportData.expenseFacts(groupId, { from, to }, factLimit(this.maxFacts));
        assertWithinFactLimit(expenses, this.maxFacts);
        const result = await this.deps.computePool.run("reports.budget-vs-actual", {
            window: { fromMs: period.from.getTime(), toMs: period.to.getTime() },
            budgets: budgets.map((budget) => ({
                budgetId: budget.id,
                categoryId: budget.categoryId,
                limitInCents: budget.limitAmount.amountInCents,
                fromMs: budget.periodStart.getTime(),
                toMs: budget.periodEnd.getTime(),
            })),
            expenses: expenses.map((expense) => ({
                categoryId: expense.categoryId,
                amountInCents: expense.amountInCents,
                dateMs: expense.date.getTime(),
            })),
        });
        const periods = new Map(budgets.map((budget) => [budget.id, budget]));
        return {
            ...result,
            rows: result.rows.map((row) => {
                const budget = periods.get(row.budgetId);
                return {
                    ...row,
                    periodStartMs: budget?.periodStart.getTime() ?? 0,
                    periodEndMs: budget?.periodEnd.getTime() ?? 0,
                };
            }),
        };
    }

    private async overlappingBudgets(groupId: string, period: ReportPeriod): Promise<Budget[]> {
        const budgets: Budget[] = [];
        for (let page = 1; ; page += 1) {
            const result = await this.deps.budgets.search({
                groupId,
                from: period.from,
                to: period.to,
                page,
                limit: BUDGET_PAGE_SIZE,
                sortBy: "id",
                order: "asc",
            });
            budgets.push(...result.items);
            if (result.items.length === 0 || budgets.length >= result.total) return budgets;
        }
    }
}
