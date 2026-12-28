import type { Request, Response } from "express";
import type { ListFeedback } from "../../application/use-cases/feedback/list-feedback.js";
import type { SendFeedback } from "../../application/use-cases/feedback/send-feedback.js";
import type { UpdateFeedbackStatus } from "../../application/use-cases/feedback/update-feedback-status.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { feedbackListQuerySchema, feedbackStatusSchema, sendFeedbackSchema } from "../schemas/feedback-schemas.js";
import { idParams } from "../schemas/param-schemas.js";
import { serializeFeedback, serializeFeedbackReceipt, serializePage } from "../serializers.js";

export interface FeedbackControllerDependencies {
    sendFeedback: SendFeedback;
    listFeedback: ListFeedback;
    updateFeedbackStatus: UpdateFeedbackStatus;
}

export class FeedbackController {
    constructor(private readonly deps: FeedbackControllerDependencies) {}

    send = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(sendFeedbackSchema, req.body);
        const feedback = await this.deps.sendFeedback.execute({
            ...body,
            context,
            ip: (req.ip ?? "unknown").replace(/^::ffff:/, ""),
            userAgent: req.get("user-agent"),
        });
        res.status(201).json(serializeFeedbackReceipt(feedback));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, order, estado, tipo } = parseSearchQuery(feedbackListQuerySchema, req.query);
        const result = await this.deps.listFeedback.execute({
            context,
            query: { page, limit, order, status: estado, type: tipo },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeFeedback));
    });

    updateStatus = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { status } = parseBody(feedbackStatusSchema, req.body);
        const view = await this.deps.updateFeedbackStatus.execute({
            context,
            feedbackId: routeParams(idParams, req).id,
            status,
        });
        res.status(200).json(serializeFeedback(view));
    });
}
