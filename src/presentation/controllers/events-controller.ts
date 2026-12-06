import type { Request, Response } from "express";
import type { ListDomainEvents } from "../../application/use-cases/events/list-domain-events.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { eventListQuerySchema } from "../schemas/event-schemas.js";
import { serializeDomainEvent, serializePage } from "../serializers.js";

export interface EventsControllerDependencies {
    listDomainEvents: ListDomainEvents;
}

export class EventsController {
    constructor(private readonly deps: EventsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, tipo, agregado, agregadoId, grupo, from, to } = parseSearchQuery(
            eventListQuerySchema,
            req.query,
        );
        const result = await this.deps.listDomainEvents.execute({
            context,
            filters: { type: tipo, aggregate: agregado, aggregateId: agregadoId, groupId: grupo, from, to },
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeDomainEvent));
    });
}
