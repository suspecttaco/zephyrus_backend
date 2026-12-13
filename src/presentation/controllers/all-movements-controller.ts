import type { Request, Response } from "express";
import type { ListAllMovements } from "../../application/use-cases/list-all-movements.js";
import type { MovementMarker, MovementMarks } from "../../application/use-cases/personal-debts/movement-marks.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { globalMovementListQuerySchema } from "../schemas/all-movements-schemas.js";
import { serializeGlobalMovement, serializeMovementTotals, serializePage } from "../serializers.js";

export interface AllMovementsControllerDependencies {
    listAllMovements: ListAllMovements;
    // Sin deudas conectadas los movimientos no llevan marcas.
    marker?: MovementMarker;
}

export class AllMovementsController {
    constructor(private readonly deps: AllMovementsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, type, category, from, to, accountIds, q, includeTotals } = parseSearchQuery(
            globalMovementListQuerySchema,
            req.query,
        );
        const result = await this.deps.listAllMovements.execute({
            context: getAuthenticatedContext(req),
            accountIds,
            query: { page, limit, sortBy, order, type, category, from, to, q },
            includeTotals,
        });
        const marks: Map<string, MovementMarks> = this.deps.marker
            ? await this.deps.marker.mark(result.page.items)
            : new Map<string, MovementMarks>();
        const body = serializePage(result.page, { page, limit }, (movement) =>
            serializeGlobalMovement(movement, marks.get(movement.id), result.accountNames),
        );
        res.status(200).json(result.totals ? { ...body, totals: serializeMovementTotals(result.totals) } : body);
    });
}
