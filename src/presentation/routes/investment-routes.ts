import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { InvestmentsController } from "../controllers/investments-controller.js";
import type { InvestmentsControllerDependencies } from "../controllers/investments-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const INVESTMENT_PATH = "/api/v1/inversiones";

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas las vea una a una.
export function addInvestmentRoutes(router: Router, deps: InvestmentsControllerDependencies): void {
    const controller = new InvestmentsController(deps);
    router
        .route(INVESTMENT_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${INVESTMENT_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${INVESTMENT_PATH}/:id/aportes`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listContributions)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.contribute)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${INVESTMENT_PATH}/:id/rendimientos`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listReturns)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.registerReturn)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
}
