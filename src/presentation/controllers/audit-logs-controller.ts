import type { Request, Response } from "express";
import type { ListAuditLogs } from "../../application/use-cases/audit/list-audit-logs.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { auditListQuerySchema } from "../schemas/audit-schemas.js";
import { serializeAuditLog, serializePage } from "../serializers.js";

export interface AuditLogsControllerDependencies {
    listAuditLogs: ListAuditLogs;
}

export class AuditLogsController {
    constructor(private readonly deps: AuditLogsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, actor, entidad, entidadId, accion, resultado, from, to } = parseSearchQuery(
            auditListQuerySchema,
            req.query,
        );
        const result = await this.deps.listAuditLogs.execute({
            context,
            filters: {
                actorId: actor,
                entity: entidad,
                entityId: entidadId,
                action: accion,
                outcome: resultado,
                from,
                to,
            },
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeAuditLog));
    });
}
