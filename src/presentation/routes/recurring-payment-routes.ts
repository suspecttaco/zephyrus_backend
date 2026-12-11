import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { RecurringPaymentsController } from "../controllers/recurring-payments-controller.js";
import type { RecurringPaymentsControllerDependencies } from "../controllers/recurring-payments-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const RECURRING_PAYMENT_PATH = "/api/v1/pagos-recurrentes";

export function addRecurringPaymentRoutes(router: Router, deps: RecurringPaymentsControllerDependencies): void {
    const controller = new RecurringPaymentsController(deps);
    router
        .route(RECURRING_PAYMENT_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    // Antes de /:id: «ocurrencias» no es un identificador.
    router
        .route(`${RECURRING_PAYMENT_PATH}/ocurrencias`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.occurrences)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${RECURRING_PAYMENT_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .put(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PUT", "DELETE"));
    router
        .route(`${RECURRING_PAYMENT_PATH}/:id/confirmaciones`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.confirm)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
