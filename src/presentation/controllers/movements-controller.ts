import type { Request, Response } from "express";
import type { DeleteMovement } from "../../application/use-cases/delete-movement.js";
import type { GetMovement, ListAccountMovements } from "../../application/use-cases/list-account-movements.js";
import type { RegisterMovement } from "../../application/use-cases/register-movement.js";
import type { UpdateMovement } from "../../application/use-cases/update-movement.js";
import type { Movement } from "../../domain/entities/movement.js";
import type { MovementMarker, MovementMarks } from "../../application/use-cases/personal-debts/movement-marks.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { createMovementSchema, movementListQuerySchema, updateMovementSchema } from "../schemas/movement-schemas.js";
import { serializeMovement, serializeMovementTotals, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { accountMovementParams, accountParams } from "../schemas/param-schemas.js";

export interface MovementsControllerDependencies {
    listAccountMovements: ListAccountMovements;
    getMovement: GetMovement;
    registerMovement: RegisterMovement;
    updateMovement: UpdateMovement;
    deleteMovement: DeleteMovement;
    unitOfWork: UnitOfWork;
    // Sin deudas conectadas los movimientos no llevan marcas.
    marker?: MovementMarker;
}

export class MovementsController {
    constructor(private readonly deps: MovementsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, type, category, from, to, q, includeTotals } = parseSearchQuery(
            movementListQuerySchema,
            req.query,
        );
        const result = await this.deps.listAccountMovements.execute({
            ...routeParams(accountParams, req),
            context: getAuthenticatedContext(req),
            query: { page, limit, sortBy, order, type, category, from, to, q },
            includeTotals,
        });
        const marks = await this.marks(result.page.items);
        const body = serializePage(result.page, { page, limit }, (movement) =>
            serializeMovement(movement, marks.get(movement.id)),
        );
        res.status(200).json(result.totals ? { ...body, totals: serializeMovementTotals(result.totals) } : body);
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const movement = await this.deps.getMovement.execute({
            ...routeParams(accountMovementParams, req),
            context: getAuthenticatedContext(req),
        });
        res.status(200).json(serializeMovement(movement, (await this.marks([movement])).get(movement.id)));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createMovementSchema, req.body);
        const movement = await this.deps.unitOfWork.run(() =>
            this.deps.registerMovement.execute({
                ...routeParams(accountParams, req),
                type: body.type,
                amountInCents: body.amountInCents,
                category: body.category ?? undefined,
                description: body.description,
                destinationAccountId: body.destinationAccountId ?? undefined,
                date: body.date ?? undefined,
                postedDate: body.postedDate ?? null,
                context,
            }),
        );
        res.status(201).json(serializeMovement(movement));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(updateMovementSchema, req.body);
        const movement = await this.deps.unitOfWork.run(() =>
            this.deps.updateMovement.execute({
                ...routeParams(accountMovementParams, req),
                context,
                edit: {
                    amountInCents: body.amountInCents,
                    type: body.type,
                    accountId: body.accountId,
                    destinationAccountId: body.destinationAccountId ?? undefined,
                    date: body.date,
                    postedDate: body.postedDate ?? null,
                    category: body.category ?? undefined,
                    description: body.description,
                },
            }),
        );
        res.status(200).json(serializeMovement(movement, (await this.marks([movement])).get(movement.id)));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.unitOfWork.run(() =>
            this.deps.deleteMovement.execute({
                ...routeParams(accountMovementParams, req),
                context,
            }),
        );
        res.status(204).end();
    });

    private async marks(movements: readonly Movement[]): Promise<Map<string, MovementMarks>> {
        return this.deps.marker ? this.deps.marker.mark(movements) : new Map();
    }
}
