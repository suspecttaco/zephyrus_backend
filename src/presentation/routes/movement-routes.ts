import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { MovementsController } from "../controllers/movements-controller.js";
import type { MovementsControllerDependencies } from "../controllers/movements-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export function addMovementRoutes(router: Router, deps: MovementsControllerDependencies): void {
    const controller = new MovementsController(deps);
    router
        .route("/api/v1/cuentas/:accountId/movimientos")
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/cuentas/:accountId/movimientos/:movementId")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .put(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PUT", "DELETE"));
}
