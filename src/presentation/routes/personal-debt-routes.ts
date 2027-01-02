import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { PersonalDebtsController } from "../controllers/personal-debts-controller.js";
import type { PersonalDebtsControllerDependencies } from "../controllers/personal-debts-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";
import { CONTACT_PATH } from "./contact-routes.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const PERSONAL_DEBT_PATH = "/api/v1/deudas-personales";

export function addPersonalDebtRoutes(router: Router, deps: PersonalDebtsControllerDependencies): void {
    const controller = new PersonalDebtsController(deps);
    router
        .route(PERSONAL_DEBT_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    // Antes de /:id: "resumen" no es un id de deuda.
    router
        .route(`${PERSONAL_DEBT_PATH}/resumen`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.summary)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${PERSONAL_DEBT_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${PERSONAL_DEBT_PATH}/:id/cobros`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listCollections)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.collect)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${PERSONAL_DEBT_PATH}/:id/anular`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.cancel)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${PERSONAL_DEBT_PATH}/:id/vencimiento`)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.setDueDate)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
    router
        .route(`${CONTACT_PATH}/:id/por-cobrar`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.receivable)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${CONTACT_PATH}/:id/cobros`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.collectContact)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
