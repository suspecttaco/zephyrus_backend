import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { CategoriesController } from "../controllers/categories-controller.js";
import type { CategoriesControllerDependencies } from "../controllers/categories-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ } = Permission;

export const CATEGORY_PATHS = ["/api/v1/categoriagastos"] as const;

export function addCategoryRoutes(router: Router, deps: CategoriesControllerDependencies): void {
    const controller = new CategoriesController(deps);
    for (const path of CATEGORY_PATHS) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, controller.list)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
        router
            .route(`${path}/:id`)
            .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    }
}
