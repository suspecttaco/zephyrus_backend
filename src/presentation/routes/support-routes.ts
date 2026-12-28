import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { SupportController } from "../controllers/support-controller.js";
import type { SupportControllerDependencies } from "../controllers/support-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export const SUPPORT_PATH = "/api/v1/soporte";

export function addSupportRoutes(router: Router, deps: SupportControllerDependencies): void {
    const controller = new SupportController(deps);
    const guard = requirePermission(Permission.SUPPORT_MANAGE);
    router
        .route(`${SUPPORT_PATH}/usuarios/:id`)
        .get(guard, noStore, rejectUnknownQuery, controller.getAccount)
        .all(guard, methodNotAllowed("GET", "HEAD"));
    router
        .route(`${SUPPORT_PATH}/usuarios/:id/enlace-contrasena`)
        .post(guard, noStore, rejectUnknownQuery, controller.sendPasswordLink)
        .all(guard, methodNotAllowed("POST"));
    router
        .route(`${SUPPORT_PATH}/usuarios/:id/cambio-correo`)
        .post(guard, noStore, rejectUnknownQuery, controller.requestEmailChange)
        .all(guard, methodNotAllowed("POST"));
    router
        .route(`${SUPPORT_PATH}/solicitudes`)
        .get(guard, noStore, controller.list)
        .all(guard, methodNotAllowed("GET", "HEAD"));
    router
        .route(`${SUPPORT_PATH}/solicitudes/:id`)
        .delete(guard, noStore, rejectUnknownQuery, controller.cancel)
        .all(guard, methodNotAllowed("DELETE"));
}
