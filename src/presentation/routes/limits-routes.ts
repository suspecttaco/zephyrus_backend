import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { LimitsController } from "../controllers/limits-controller.js";
import type { LimitsControllerDependencies } from "../controllers/limits-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ } = Permission;

export function addLimitsRoutes(router: Router, deps: LimitsControllerDependencies): void {
    const controller = new LimitsController(deps);
    router
        .route("/api/v1/limites")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.user)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/grupos/:id/limites")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.household)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
