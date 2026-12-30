import type { Request, Response } from "express";
import type { z } from "zod";
import { resolveAnalyticsPeriod, resolveReportPeriod } from "../../application/report-period.js";
import type { ReportPeriod } from "../../application/report-period.js";
import type { TimeZoneResolver } from "../../application/time-zone-resolver.js";
import type {
    ExportExecutiveReport,
    ExportFormat,
} from "../../application/use-cases/reports/export-executive-report.js";
import type { GetAnalyticsReport } from "../../application/use-cases/reports/get-analytics-report.js";
import type { GetBalanceReport } from "../../application/use-cases/reports/get-balance-report.js";
import type { GetBudgetReport } from "../../application/use-cases/reports/get-budget-report.js";
import type { GetMonthlyReport } from "../../application/use-cases/reports/get-monthly-report.js";
import type { GetDistributionReport } from "../../application/use-cases/reports/get-distribution-report.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { monthlyReportQuerySchema, personalPeriodQuerySchema, reportQuerySchema } from "../schemas/report-schemas.js";
import {
    serializeAnalyticsReport,
    serializeBalanceReport,
    serializeBudgetReport,
    serializeDistributionReport,
    serializeMonthlyReport,
    serializePersonalBalance,
    serializePersonalDistribution,
} from "../serializers.js";

const CONTENT_TYPES: Record<ExportFormat, string> = {
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
    csv: "text/csv; charset=utf-8",
};

export interface ReportsControllerDependencies {
    getBalanceReport: GetBalanceReport;
    getDistributionReport: GetDistributionReport;
    getBudgetReport: GetBudgetReport;
    getAnalyticsReport: GetAnalyticsReport;
    getMonthlyReport: GetMonthlyReport;
    exportExecutiveReport: ExportExecutiveReport;
    now?: () => Date;
    zones: TimeZoneResolver;
}

export class ReportsController {
    constructor(private readonly deps: ReportsControllerDependencies) {}

    balance = asyncHandler(async (req: Request, res: Response) => {
        const { context, groupId, period } = await this.parse(req);
        const report = await this.deps.getBalanceReport.execute({ context, groupId, period });
        res.status(200).json({ data: serializeBalanceReport(report) });
    });

    distribution = asyncHandler(async (req: Request, res: Response) => {
        const { context, groupId, period } = await this.parse(req);
        const report = await this.deps.getDistributionReport.execute({ context, groupId, period });
        res.status(200).json({ data: serializeDistributionReport(report) });
    });

    personalBalance = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const report = await this.deps.getBalanceReport.executePersonal({ context });
        res.status(200).json({ data: serializePersonalBalance(report) });
    });

    personalDistribution = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(personalPeriodQuerySchema, req.query);
        const period = await this.periodFor(context.ownerUserId, query);
        const report = await this.deps.getDistributionReport.executePersonal({ context, period });
        res.status(200).json({ data: serializePersonalDistribution(report) });
    });

    budget = asyncHandler(async (req: Request, res: Response) => {
        const { context, groupId, period } = await this.parse(req);
        const report = await this.deps.getBudgetReport.execute({ context, groupId, period });
        res.status(200).json({ data: serializeBudgetReport(report) });
    });

    analytics = asyncHandler(async (req: Request, res: Response) => {
        const { context, groupId, period } = await this.parse(req, resolveAnalyticsPeriod);
        const report = await this.deps.getAnalyticsReport.execute({ context, groupId, period });
        res.status(200).json({ data: serializeAnalyticsReport(report) });
    });

    monthly = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { mes, grupo } = parseSearchQuery(monthlyReportQuerySchema, req.query);
        const report = await this.deps.getMonthlyReport.execute({ context, month: mes, groupId: grupo });
        res.status(200).json({ data: serializeMonthlyReport(report) });
    });

    exportExcel = this.exportReport("xlsx");

    exportPdf = this.exportReport("pdf");

    exportCsv = this.exportReport("csv");

    private exportReport(format: ExportFormat) {
        return asyncHandler(async (req: Request, res: Response) => {
            const { context, groupId, period } = await this.parse(req, resolveAnalyticsPeriod);
            const file = await this.deps.exportExecutiveReport.execute({ context, groupId, period, format });
            res.status(200);
            res.setHeader("Content-Type", CONTENT_TYPES[format]);
            res.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
            res.setHeader("Content-Length", file.bytes.length);
            res.end(Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength));
        });
    }

    private async parse(req: Request, resolve: typeof resolveReportPeriod = resolveReportPeriod) {
        const context = getAuthenticatedContext(req);
        const { grupo, ...query } = parseSearchQuery(reportQuerySchema, req.query);
        const period = await this.periodFor(context.ownerUserId, query, resolve);
        return { context, groupId: grupo, period };
    }

    private async periodFor(
        userId: string,
        { mes, from, to }: z.output<typeof personalPeriodQuerySchema>,
        resolve: typeof resolveReportPeriod = resolveReportPeriod,
    ): Promise<ReportPeriod> {
        const zone = await this.deps.zones.forUser(userId);
        return resolve({ month: mes, from, to }, (this.deps.now ?? (() => new Date()))(), zone);
    }
}
