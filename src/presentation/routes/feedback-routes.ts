import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { FeedbackController } from "../controllers/feedback-controller.js";
import type { FeedbackControllerDependencies } from "../controllers/feedback-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { FEEDBACK_SEND, FEEDBACK_MANAGE } = Permission;

export const FEEDBACK_PATH = "/api/v1/comentarios";

export function addFeedbackRoutes(router: Router, deps: FeedbackControllerDependencies): void {
    const controller = new FeedbackController(deps);
    router
        .route(FEEDBACK_PATH)
        .get(requirePermission(FEEDBACK_MANAGE), noStore, controller.list)
        .post(requirePermission(FEEDBACK_SEND), noStore, rejectUnknownQuery, controller.send)
        .all(requirePermission(FEEDBACK_SEND), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${FEEDBACK_PATH}/:id`)
        .patch(requirePermission(FEEDBACK_MANAGE), noStore, rejectUnknownQuery, controller.updateStatus)
        .all(requirePermission(FEEDBACK_MANAGE), methodNotAllowed("PATCH"));
}
