import type { Request, Response } from "express";
import type { CreateParticipation } from "../../application/use-cases/participations/create-participation.js";
import type { DeleteParticipation } from "../../application/use-cases/participations/delete-participation.js";
import type { GetParticipation } from "../../application/use-cases/participations/get-participation.js";
import type { ListParticipations } from "../../application/use-cases/participations/list-participations.js";
import type { UpdateParticipation } from "../../application/use-cases/participations/update-participation.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createParticipationSchema,
    participationListQuerySchema,
    updateParticipationSchema,
} from "../schemas/participation-schemas.js";
import { serializePage, serializeParticipation } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface ParticipationsControllerDependencies {
    listParticipations: ListParticipations;
    getParticipation: GetParticipation;
    createParticipation: CreateParticipation;
    updateParticipation: UpdateParticipation;
    deleteParticipation: DeleteParticipation;
}

export class ParticipationsController {
    constructor(private readonly deps: ParticipationsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { expenseId, ...query } = parseSearchQuery(participationListQuerySchema, req.query);
        const page = await this.deps.listParticipations.execute({ context, expenseId, query });
        res.status(200).json(serializePage(page, query, serializeParticipation));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const participation = await this.deps.getParticipation.execute({
            context,
            participationId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeParticipation(participation));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createParticipationSchema, req.body);
        const participation = await this.deps.createParticipation.execute({ context, ...body });
        res.status(201).json(serializeParticipation(participation));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { amountInCents } = parseBody(updateParticipationSchema, req.body);
        const participation = await this.deps.updateParticipation.execute({
            context,
            participationId: routeParams(idParams, req).id,
            amountInCents,
        });
        res.status(200).json(serializeParticipation(participation));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteParticipation.execute({ context, participationId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
