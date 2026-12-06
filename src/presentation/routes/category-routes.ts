import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { CategoriesController } from "../controllers/categories-controller.js";
import type { CategoriesControllerDependencies } from "../controllers/categories-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_MANAGE } = Permission;

export const CATEGORY_PATHS = ["/api/v1/categoriagastos", "/api/v1/categories"] as const;

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas vea ambas.
export function addCategoryRoutes(router: Router, deps: CategoriesControllerDependencies): void {
    const controller = new CategoriesController(deps);
    for (const path of CATEGORY_PATHS) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, controller.list)
            .post(requirePermission(RESOURCE_MANAGE), noStore, rejectUnknownQuery, controller.create)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
        router
            .route(`${path}/:id`)
            .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
            .patch(requirePermission(RESOURCE_MANAGE), noStore, rejectUnknownQuery, controller.rename)
            .delete(requirePermission(RESOURCE_MANAGE), rejectUnknownQuery, controller.remove)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
    }
}
