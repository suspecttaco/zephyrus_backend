import type { Request, Response } from "express";
import type { GetMyShareDetail } from "../../application/use-cases/my-share/get-my-share-detail.js";
import type { GetMyShare } from "../../application/use-cases/my-share/get-my-share.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import { myShareDetailQuerySchema } from "../schemas/my-share-schemas.js";
import { serializeMyShareLine, serializeMyShareSummary, serializePage } from "../serializers.js";

export interface MyShareControllerDependencies {
    getMyShare: GetMyShare;
    getMyShareDetail: GetMyShareDetail;
}

export class MyShareController {
    constructor(private readonly deps: MyShareControllerDependencies) {}

    summary = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const summary = await this.deps.getMyShare.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json({ data: serializeMyShareSummary(summary) });
    });

    detail = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        // Valida antes de autorizar, como /libreta: el 400 no depende de la pertenencia.
        const { page, limit, ...filters } = parseSearchQuery(myShareDetailQuerySchema, req.query);
        const result = await this.deps.getMyShareDetail.execute({
            context,
            groupId: routeParams(idParams, req).id,
            filters,
            query: { page, limit },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeMyShareLine));
    });
}
