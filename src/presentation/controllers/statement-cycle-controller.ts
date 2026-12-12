import type { Request, Response } from "express";
import type { GetStatementCycleView } from "../../application/use-cases/get-statement-cycle-view.js";
import type { MovementMarker, MovementMarks } from "../../application/use-cases/personal-debts/movement-marks.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import { statementCycleQuerySchema } from "../schemas/statement-cycle-schemas.js";
import { serializeStatementCycleView } from "../serializers.js";

export interface StatementCycleControllerDependencies {
    getStatementCycleView: GetStatementCycleView;
    marker?: MovementMarker;
}

export class StatementCycleController {
    constructor(private readonly deps: StatementCycleControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, cutOffDate } = parseSearchQuery(statementCycleQuerySchema, req.query);
        const view = await this.deps.getStatementCycleView.execute({
            context: getAuthenticatedContext(req),
            accountId: routeParams(idParams, req).id,
            cutOffDate,
            page,
            limit,
        });
        const marks: Map<string, MovementMarks> = this.deps.marker
            ? await this.deps.marker.mark(view.items.map((entry) => entry.movement))
            : new Map<string, MovementMarks>();
        res.status(200).json(serializeStatementCycleView(view, { page, limit }, marks));
    });
}
