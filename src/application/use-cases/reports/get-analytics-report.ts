import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IReportDataRepository } from "../../../domain/repositories/report-data-repository.js";
import type { ComputeOutput, ComputePool } from "../../compute-pool.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { netsFromCrossBalances } from "../../net-balances.js";
import { passThroughReportCache } from "../../report-cache.js";
import type { ReportCache } from "../../report-cache.js";
import { calendarMonths, MAX_REPORT_FACTS } from "../../report-period.js";
import type { ReportPeriod } from "../../report-period.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { AnalyticsReport } from "./report-types.js";
import { assertWithinFactLimit, factLimit } from "./report-support.js";

export interface GetAnalyticsReportDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    reportData: IReportDataRepository;
    crossBalances: ICrossBalanceRepository;
    computePool: ComputePool;
    reportCache?: ReportCache;
    maxFacts?: number;
    now?: () => Date;
    zones?: TimeZoneResolver;
}

// Lo que se cachea: milisegundos y sin asOf, para sobrevivir al viaje por JSON de Redis.
interface AnalyticsCore {
    analytics: ComputeOutput<"reports.household-analytics">;
    debts: ComputeOutput<"reports.simplified-debts">;
}

export class GetAnalyticsReport {
    private readonly reportCache: ReportCache;
    private readonly maxFacts: number;
    private readonly now: () => Date;
    private readonly zones: TimeZoneResolver;

    constructor(private readonly deps: GetAnalyticsReportDependencies) {
        this.zones = deps.zones ?? fixedTimeZoneResolver();
        this.reportCache = deps.reportCache ?? passThroughReportCache;
        this.maxFacts = deps.maxFacts ?? MAX_REPORT_FACTS;
        this.now = deps.now ?? (() => new Date());
    }

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
    }): Promise<AnalyticsReport> {
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        const zone = await this.zones.forUser(input.context.ownerUserId);
        // Los meses de la serie dependen de la zona: sin ella en la clave, dos zonas compartirían el mismo cálculo.
        const core = await this.reportCache.read(
            { groupId: group.id, report: `analytics:${zone}`, period: input.period },
            () => this.compute(group.id, input.period, zone),
        );
        const { analytics, debts } = core;
        return {
            groupId: group.id,
            asOf: this.now(),
            period: { from: input.period.from, to: input.period.to },
            series: analytics.series.map(({ fromMs, toMs, ...row }) => ({
                ...row,
                from: new Date(fromMs),
                to: new Date(toMs),
            })),
            summary: analytics.summary,
            trend: analytics.trend,
            members: analytics.members,
            debts,
        };
    }

    private async compute(groupId: string, period: ReportPeriod, zone: string): Promise<AnalyticsCore> {
        const [analytics, debts] = await Promise.all([this.analytics(groupId, period, zone), this.debts(groupId)]);
        return { analytics, debts };
    }

    private async analytics(
        groupId: string,
        period: ReportPeriod,
        zone: string,
    ): Promise<ComputeOutput<"reports.household-analytics">> {
        const limit = factLimit(this.maxFacts);
        const now = this.now().getTime();
        const [members, expenses, shares] = await Promise.all([
            this.deps.memberships.findByGroup(groupId),
            this.deps.reportData.expenseFacts(groupId, period, limit),
            this.deps.reportData.shareFacts(groupId, period, limit),
        ]);
        assertWithinFactLimit(expenses, this.maxFacts);
        assertWithinFactLimit(shares, this.maxFacts);
        return this.deps.computePool.run("reports.household-analytics", {
            months: calendarMonths(period, zone).map((month) => ({
                month: month.month,
                fromMs: month.from.getTime(),
                toMs: month.to.getTime(),
                complete: month.from >= period.from && month.to <= period.to && month.to.getTime() <= now,
            })),
            memberIds: members.map((member) => member.userId),
            expenses: expenses.map(({ id, paidBy, amountInCents, date }) => ({
                id,
                paidBy,
                amountInCents,
                dateMs: date.getTime(),
            })),
            shares,
        });
    }

    private async debts(groupId: string): Promise<ComputeOutput<"reports.simplified-debts">> {
        const [rows, members] = await Promise.all([
            this.deps.crossBalances.findByGroup(groupId),
            this.deps.memberships.findByGroup(groupId),
        ]);
        const nets = netsFromCrossBalances(
            rows,
            members.map((member) => member.userId),
        );
        return this.deps.computePool.run("reports.simplified-debts", {
            nets: nets.map(({ userId, net }) => ({ userId, netInCents: net })),
        });
    }
}
