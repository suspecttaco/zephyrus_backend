import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { AllMovementsController } from "../controllers/all-movements-controller.js";
import type { AllMovementsControllerDependencies } from "../controllers/all-movements-controller.js";
import { StatementCycleController } from "../controllers/statement-cycle-controller.js";
import type { StatementCycleControllerDependencies } from "../controllers/statement-cycle-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

const { RESOURCE_READ } = Permission;

export type AllMovementsRouteDependencies = AllMovementsControllerDependencies & StatementCycleControllerDependencies;

export function addAllMovementsRoutes(router: Router, deps: AllMovementsRouteDependencies): void {
    const movements = new AllMovementsController(deps);
    const cycles = new StatementCycleController(deps);
    router
        .route("/api/v1/movimientos")
        .get(requirePermission(RESOURCE_READ), noStore, movements.list)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/cuentas/:id/ciclos")
        .get(requirePermission(RESOURCE_READ), noStore, cycles.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
