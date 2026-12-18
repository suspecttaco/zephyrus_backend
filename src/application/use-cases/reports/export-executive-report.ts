import { UnprocessableEntityError } from "../../../domain/errors.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { ComputePool } from "../../compute-pool.js";
import { countExportRows } from "../../compute/reports/executive-document.js";
import type { ExecutiveReportData } from "../../executive-report-data.js";
import { authorizeReportAccess } from "../../guards/authorize-report-access.js";
import { MAX_EXPORT_BYTES, MAX_EXPORT_ROWS } from "../../report-period.js";
import type { ReportPeriod } from "../../report-period.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { monthOf } from "../../month-range.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { GetAnalyticsReport } from "./get-analytics-report.js";
import type { GetBalanceReport } from "./get-balance-report.js";
import type { GetBudgetReport } from "./get-budget-report.js";
import type { GetDistributionReport } from "./get-distribution-report.js";

export type ExportFormat = "xlsx" | "pdf" | "csv";

export interface ExportedReport {
    format: ExportFormat;
    bytes: Uint8Array;
    fileName: string;
}

export interface ExportExecutiveReportDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    users: Pick<IUserRepository, "findById">;
    balance: Pick<GetBalanceReport, "executeHousehold">;
    distribution: Pick<GetDistributionReport, "executeHousehold">;
    budget: Pick<GetBudgetReport, "execute">;
    analytics: Pick<GetAnalyticsReport, "execute">;
    computePool: ComputePool;
    maxRows?: number;
    maxBytes?: number;
    now?: () => Date;
    zones?: TimeZoneResolver;
}

const TASK_BY_FORMAT = {
    xlsx: "reports.export-xlsx",
    pdf: "reports.export-pdf",
    csv: "reports.export-csv",
} as const;

// Día civil en la zona del usuario, igual que el resto de fechas del reporte; `to` es exclusivo.
function localDay(instant: Date, timeZone: string): string {
    const { year, month } = monthOf(instant, timeZone);
    const day = Number(new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric" }).format(instant));
    return `${String(year)}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

export function exportFileName(period: ReportPeriod, format: ExportFormat, timeZone: string): string {
    const last = new Date(period.to.getTime() - 1);
    return `reporte-ejecutivo-${localDay(period.from, timeZone)}-${localDay(last, timeZone)}.${format}`;
}

export class ExportExecutiveReport {
    private readonly maxRows: number;
    private readonly maxBytes: number;
    private readonly now: () => Date;

    constructor(private readonly deps: ExportExecutiveReportDependencies) {
        this.maxRows = deps.maxRows ?? MAX_EXPORT_ROWS;
        this.maxBytes = deps.maxBytes ?? MAX_EXPORT_BYTES;
        this.now = deps.now ?? (() => new Date());
    }

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        period: ReportPeriod;
        format: ExportFormat;
    }): Promise<ExportedReport> {
        const generatedAtMs = this.now().getTime();
        const timeZone = await (this.deps.zones ?? fixedTimeZoneResolver()).forUser(input.context.ownerUserId);
        const { group } = await authorizeReportAccess(this.deps, input.context, input.groupId);
        const query = { context: input.context, groupId: group.id, period: input.period };
        const [balance, distribution, budget, analytics] = await Promise.all([
            this.deps.balance.executeHousehold(query),
            this.deps.distribution.executeHousehold(query),
            this.deps.budget.execute(query),
            this.deps.analytics.execute(query),
        ]);
        const memberNames = await this.memberNames(group.id, [
            ...balance.household.members.map((member) => member.userId),
            ...distribution.household.byPerson.map((person) => person.userId),
            ...analytics.members.map((member) => member.userId),
            ...analytics.debts.nodes.map((node) => node.userId),
        ]);
        const data: ExecutiveReportData = {
            group: { name: group.name },
            generatedAtMs,
            timeZone,
            period: { fromMs: input.period.from.getTime(), toMs: input.period.to.getTime() },
            memberNames,
            balance: {
                expenseCount: balance.period.expenseCount,
                expensesInCents: balance.period.expensesInCents,
                totalOwedInCents: balance.household.totalOwedInCents,
                members: balance.household.members,
            },
            distribution: distribution.household,
            budget: {
                rows: budget.rows.map((row) => ({
                    budgetId: row.budgetId,
                    categoryName: row.categoryName,
                    periodStartMs: row.periodStart.getTime(),
                    periodEndMs: row.periodEnd.getTime(),
                    limitInCents: row.limitInCents,
                    consumedInCents: row.consumedInCents,
                    remainingInCents: row.remainingInCents,
                    deviationInCents: row.deviationInCents,
                    usedPercent: row.usedPercent,
                    exceeded: row.exceeded,
                })),
                unbudgeted: budget.unbudgeted.map((row) => ({
                    categoryName: row.categoryName,
                    spentInCents: row.spentInCents,
                })),
                totals: budget.totals,
            },
            analytics: {
                series: analytics.series.map(({ from, to, ...row }) => ({
                    ...row,
                    fromMs: from.getTime(),
                    toMs: to.getTime(),
                })),
                summary: analytics.summary,
                trend: analytics.trend,
                members: analytics.members,
                debts: analytics.debts,
            },
        };
        if (countExportRows(data) > this.maxRows) throw new UnprocessableEntityError("report_too_large");
        const { bytes } = await this.deps.computePool.run(TASK_BY_FORMAT[input.format], data);
        if (bytes.length > this.maxBytes) throw new UnprocessableEntityError("report_too_large");
        return { format: input.format, bytes, fileName: exportFileName(input.period, input.format, timeZone) };
    }

    // Solo User.name y solo de miembros actuales, nunca el correo: quien dejó el hogar conserva su registro de usuario
    // pero no se lee ni se muestra; queda en null y el documento lo etiqueta como ex miembro.
    private async memberNames(groupId: string, ids: string[]): Promise<ExecutiveReportData["memberNames"]> {
        const current = new Set((await this.deps.memberships.findByGroup(groupId)).map((member) => member.userId));
        const distinct = [...new Set(ids)];
        const users = await Promise.all(
            distinct.map((id) => (current.has(id) ? this.deps.users.findById(id) : Promise.resolve(null))),
        );
        return distinct.map((userId, index) => ({ userId, name: users[index]?.name ?? null }));
    }
}
