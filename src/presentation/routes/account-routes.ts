import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { AccountsController } from "../controllers/accounts-controller.js";
import type { AccountsControllerDependencies } from "../controllers/accounts-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export function addAccountRoutes(router: Router, deps: AccountsControllerDependencies): void {
    const controller = new AccountsController(deps);
    router
        .route("/api/v1/cuentas")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    // Antes de `/:id`: de lo contrario `cortes` se leería como un id.
    router
        .route("/api/v1/cuentas/cortes")
        .get(requirePermission(RESOURCE_READ), noStore, controller.cutoffs)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/cuentas/:id")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .put(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PUT", "DELETE"));
    router
        .route("/api/v1/cuentas/:id/resumen")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.summary)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/cuentas/:id/pagos")
        .get(requirePermission(RESOURCE_READ), noStore, controller.listPayments)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.registerPayment)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
}
