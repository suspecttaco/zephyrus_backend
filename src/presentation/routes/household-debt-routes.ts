import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { HouseholdDebtsController } from "../controllers/household-debts-controller.js";
import type { HouseholdDebtsControllerDependencies } from "../controllers/household-debts-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const HOUSEHOLD_DEBT_PATH = "/api/v1/deudas-hogar";

export function addHouseholdDebtRoutes(router: Router, deps: HouseholdDebtsControllerDependencies): void {
    const controller = new HouseholdDebtsController(deps);
    router
        .route(HOUSEHOLD_DEBT_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    // Antes de /:id: "resumen" no es un id de deuda.
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/resumen`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.summary)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/cobros`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listCollections)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.collect)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/disputar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.dispute)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/retirar-disputa`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.withdrawDispute)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/resolver-disputa`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.resolveDispute)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/anular`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.cancel)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${HOUSEHOLD_DEBT_PATH}/:id/vencimiento`)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.setDueDate)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
}
