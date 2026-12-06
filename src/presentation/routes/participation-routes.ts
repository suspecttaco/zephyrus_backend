import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ParticipationsController } from "../controllers/participations-controller.js";
import type { ParticipationsControllerDependencies } from "../controllers/participations-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export function addParticipationRoutes(router: Router, deps: ParticipationsControllerDependencies): void {
    const controller = new ParticipationsController(deps);
    router
        .route("/api/v1/participaciongastos")
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/participaciongastos/:id")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
}
