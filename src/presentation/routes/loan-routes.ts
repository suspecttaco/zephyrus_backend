import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { LoansController } from "../controllers/loans-controller.js";
import type { LoansControllerDependencies } from "../controllers/loans-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const LOAN_PATH = "/api/v1/prestamos";

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas las vea una a una.
export function addLoanRoutes(router: Router, deps: LoansControllerDependencies): void {
    const controller = new LoansController(deps);
    router
        .route(LOAN_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${LOAN_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${LOAN_PATH}/:id/liquidar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.liquidate)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${LOAN_PATH}/:id/abonos`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listPayments)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.registerPayment)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
}
