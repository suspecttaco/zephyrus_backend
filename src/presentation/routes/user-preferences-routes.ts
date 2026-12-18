import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { UserPreferencesController } from "../controllers/user-preferences-controller.js";
import type { UserPreferencesControllerDependencies } from "../controllers/user-preferences-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

// Como en /usuarios/:id, el id no se valida: uno ajeno, inexistente o mal formado es el mismo 404.
export function addUserPreferencesRoutes(router: Router, deps: UserPreferencesControllerDependencies): void {
    const controller = new UserPreferencesController(deps);
    router
        .route("/api/v1/usuarios/:id/preferencias")
        .get(requirePermission(Permission.USERS_READ_SELF), noStore, rejectUnknownQuery, controller.get)
        .patch(requirePermission(Permission.USERS_READ_SELF), noStore, rejectUnknownQuery, controller.update)
        .all(requirePermission(Permission.USERS_READ_SELF), methodNotAllowed("GET", "HEAD", "PATCH"));
    router
        .route("/api/v1/monedas")
        .get(requirePermission(Permission.PROFILE_READ), noStore, rejectUnknownQuery, controller.listCurrencies)
        .all(requirePermission(Permission.PROFILE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/locales")
        .get(requirePermission(Permission.PROFILE_READ), noStore, rejectUnknownQuery, controller.listLocales)
        .all(requirePermission(Permission.PROFILE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/zonas-horarias")
        .get(requirePermission(Permission.PROFILE_READ), noStore, rejectUnknownQuery, controller.listTimeZones)
        .all(requirePermission(Permission.PROFILE_READ), methodNotAllowed("GET", "HEAD"));
}
