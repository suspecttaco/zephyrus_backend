import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ContactsController } from "../controllers/contacts-controller.js";
import type { ContactsControllerDependencies } from "../controllers/contacts-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const CONTACT_PATH = "/api/v1/contactos";

export function addContactRoutes(router: Router, deps: ContactsControllerDependencies): void {
    const controller = new ContactsController(deps);
    router
        .route(CONTACT_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${CONTACT_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
    router
        .route(`${CONTACT_PATH}/:id/archivar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.archive)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${CONTACT_PATH}/:id/restaurar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.restore)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
