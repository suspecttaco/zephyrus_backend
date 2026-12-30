import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import {
    householdCategoryTarget,
    personalCategoryTarget,
    ScopedCategoriesController,
    type CategoryTarget,
    type ScopedCategoriesControllerDependencies,
} from "../controllers/scoped-categories-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const HOUSEHOLD_CATEGORIES_PATH = "/api/v1/grupos/:id/categorias";
export const PERSONAL_CATEGORIES_PATH = "/api/v1/categorias";

// El rol en el hogar lo exige el caso de uso; el permiso global es el mismo que pide authorizeInGroup para gestionarlo.
export function addHouseholdCategoryRoutes(router: Router, deps: ScopedCategoriesControllerDependencies): void {
    addScopedCategoryRoutes(router, HOUSEHOLD_CATEGORIES_PATH, deps, householdCategoryTarget);
}

export function addPersonalCategoryRoutes(router: Router, deps: ScopedCategoriesControllerDependencies): void {
    addScopedCategoryRoutes(router, PERSONAL_CATEGORIES_PATH, deps, personalCategoryTarget);
}

function addScopedCategoryRoutes(
    router: Router,
    base: string,
    deps: ScopedCategoriesControllerDependencies,
    target: CategoryTarget,
): void {
    const controller = new ScopedCategoriesController(deps, target);
    router
        .route(base)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${base}/:categoryId`)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.rename)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.archive)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH", "DELETE"));
    router
        .route(`${base}/:categoryId/restaurar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.restore)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
