import type { Request, Response } from "express";
import type { GetDashboardSummary } from "../../application/use-cases/dashboard/get-dashboard-summary.js";
import type { MovementMarker, MovementMarks } from "../../application/use-cases/personal-debts/movement-marks.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { dashboardQuerySchema } from "../schemas/dashboard-schemas.js";
import { serializeDashboardSummary } from "../serializers.js";

export interface DashboardControllerDependencies {
    getDashboardSummary: GetDashboardSummary;
    marker?: MovementMarker;
}

export class DashboardController {
    constructor(private readonly deps: DashboardControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const { recentLimit, upcomingDays } = parseSearchQuery(dashboardQuerySchema, req.query);
        const summary = await this.deps.getDashboardSummary.execute({
            context: getAuthenticatedContext(req),
            recentLimit,
            upcomingDays,
        });
        const marks: Map<string, MovementMarks> = this.deps.marker
            ? await this.deps.marker.mark(summary.recentMovements.page.items)
            : new Map<string, MovementMarks>();
        res.status(200).json(serializeDashboardSummary(summary, marks));
    });
}
