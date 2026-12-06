import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { SessionController } from "../controllers/session-controller.js";
import type { SessionControllerDependencies } from "../controllers/session-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export function addSessionRoutes(router: Router, deps: SessionControllerDependencies): void {
    const controller = new SessionController(deps);
    router
        .route("/api/v1/auth/logout")
        .post(requirePermission(Permission.PROFILE_READ), noStore, rejectUnknownQuery, controller.logout)
        .all(requirePermission(Permission.PROFILE_READ), methodNotAllowed("POST"));
}
