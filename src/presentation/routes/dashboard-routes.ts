import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { DashboardController } from "../controllers/dashboard-controller.js";
import type { DashboardControllerDependencies } from "../controllers/dashboard-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

const { RESOURCE_READ } = Permission;

export function addDashboardRoutes(router: Router, deps: DashboardControllerDependencies): void {
    const controller = new DashboardController(deps);
    router
        .route("/api/v1/tablero")
        .get(requirePermission(RESOURCE_READ), noStore, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
