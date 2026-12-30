import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IReportDataRepository } from "../../../domain/repositories/report-data-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { ComputePool, ComputeOutput } from "../../compute-pool.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { passThroughReportCache } from "../../report-cache.js";
import type { ReportCache } from "../../report-cache.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";
import type { ReportPeriod } from "../../report-period.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { DistributionReport, PersonalDistributionReport } from "./report-types.js";
import { assertWithinFactLimit, factLimit } from "./report-support.js";

export interface GetDistributionReportDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    reportData: IReportDataRepository;
    accounts: IAccountRepository;
    categories: CategoryResolver;
    computePool: ComputePool;
    reportCache?: ReportCache;
    maxFacts?: number;
}

export class GetDistributionReport {
    private readonly reportCache: ReportCache;
    private readonly maxFacts: number;

    constructor(private readonly deps: GetDistributionReportDependencies) {
        this.reportCache = deps.reportCache ?? passThroughReportCache;
        this.maxFacts = deps.maxFacts ?? MAX_REPORT_FACTS;
    }

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<DistributionReport> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        const [household, personal] = await Promise.all([
            this.cachedHousehold(group.id, input.period),
            this.personal(input.context.ownerUserId, input.period),
        ]);
        return {
            ...(await this.assemble(group.id, household, input.period)),
            personal: await this.named(input.context.ownerUserId, personal),
        };
    }

    // Sin leer cuentas ni movimientos del solicitante: para consumidores que solo necesitan el hogar.
    async executeHousehold(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<Omit<DistributionReport, "personal">> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        return this.assemble(group.id, await this.cachedHousehold(group.id, input.period), input.period);
    }

    async executePersonal(input: {
        context: AuthenticatedContext;
        period: ReportPeriod;
    }): Promise<PersonalDistributionReport> {
        const userId = input.context.ownerUserId;
        return {
            period: { from: input.period.from, to: input.period.to },
            personal: await this.named(userId, await this.personal(userId, input.period)),
        };
    }

    private async named(
        userId: string,
        personal: ComputeOutput<"reports.personal-distribution">,
    ): Promise<DistributionReport["personal"]> {
        const names = await this.deps.categories.namesFor(
            { userId },
            personal.byCategory.map((row) => row.category),
        );
        return {
            ...personal,
            byCategory: personal.byCategory.map((row) => ({
                category: row.category,
                categoryName: names.get(row.category) ?? "Unknown",
                totalInCents: row.totalInCents,
                percent: row.percent,
            })),
        };
    }

    private cachedHousehold(
        groupId: string,
        period: ReportPeriod,
    ): Promise<ComputeOutput<"reports.household-distribution">> {
        return this.reportCache.read({ groupId, report: "distribution", period }, () =>
            this.household(groupId, period),
        );
    }

    private async assemble(
        groupId: string,
        household: ComputeOutput<"reports.household-distribution">,
        period: ReportPeriod,
    ): Promise<Omit<DistributionReport, "personal">> {
        const names = await this.deps.categories.namesFor(
            { groupId },
            household.byCategory.map((row) => row.categoryId),
        );
        return {
            groupId,
            period: { from: period.from, to: period.to },
            household: {
                ...household,
                byCategory: household.byCategory.map((row) => ({
                    categoryId: row.categoryId,
                    categoryName: names.get(row.categoryId) ?? "Unknown",
                    count: row.count,
                    totalInCents: row.totalInCents,
                    percent: row.percent,
                })),
            },
        };
    }

    private async household(
        groupId: string,
        period: ReportPeriod,
    ): Promise<ComputeOutput<"reports.household-distribution">> {
        const limit = factLimit(this.maxFacts);
        const [expenses, shares] = await Promise.all([
            this.deps.reportData.expenseFacts(groupId, period, limit),
            this.deps.reportData.shareFacts(groupId, period, limit),
        ]);
        assertWithinFactLimit(expenses, this.maxFacts);
        assertWithinFactLimit(shares, this.maxFacts);
        return this.deps.computePool.run("reports.household-distribution", {
            expenses: expenses.map(({ id, categoryId, paidBy, amountInCents }) => ({
                id,
                categoryId,
                paidBy,
                amountInCents,
            })),
            shares,
        });
    }

    // Solo las cuentas del solicitante, también para administradores: el reparto personal nunca cruza usuarios.
    private async personal(
        userId: string,
        period: ReportPeriod,
    ): Promise<ComputeOutput<"reports.personal-distribution">> {
        const accounts = await this.deps.accounts.findByUser(userId);
        const movements = await this.deps.reportData.movementFacts(
            accounts.map((account) => account.id),
            period,
            factLimit(this.maxFacts),
        );
        assertWithinFactLimit(movements, this.maxFacts);
        return this.deps.computePool.run("reports.personal-distribution", {
            accounts: accounts.map((account) => ({ id: account.id, name: account.name })),
            movements,
        });
    }
}
