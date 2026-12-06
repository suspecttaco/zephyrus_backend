import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { UsersController } from "../controllers/users-controller.js";
import type { UsersControllerDependencies } from "../controllers/users-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

// Estas rutas no validan el UUID: un id que no es UUID da 404 (o 403), no 400, porque un id mal formado se trata como un recurso que no existe.
// La guardia va siempre primero para que 403 gane a 400, 404 y 405.
export function addUserRoutes(router: Router, deps: UsersControllerDependencies): void {
    const controller = new UsersController(deps);
    router
        .route("/api/v1/usuarios")
        .get(requirePermission(Permission.USERS_LIST), noStore, controller.list)
        .post(requirePermission(Permission.USERS_CHANGE_ROLE), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(Permission.USERS_LIST), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/usuarios/:id")
        .get(requirePermission(Permission.USERS_READ_SELF), noStore, rejectUnknownQuery, controller.get)
        .patch(requirePermission(Permission.USERS_READ_SELF), noStore, rejectUnknownQuery, controller.update)
        .delete(requirePermission(Permission.USERS_CHANGE_ROLE), rejectUnknownQuery, controller.remove)
        .all(requirePermission(Permission.USERS_CHANGE_ROLE), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
    router
        .route("/api/v1/usuarios/:id/rol")
        .patch(requirePermission(Permission.USERS_CHANGE_ROLE), noStore, rejectUnknownQuery, controller.changeRole)
        .all(requirePermission(Permission.USERS_CHANGE_ROLE), methodNotAllowed("PATCH"));
}
