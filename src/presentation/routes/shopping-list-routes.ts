import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ShoppingListsController } from "../controllers/shopping-lists-controller.js";
import type { ShoppingListsControllerDependencies } from "../controllers/shopping-lists-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const SHOPPING_LIST_PATH = "/api/v1/listas-compras";

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas las vea una a una.
export function addShoppingListRoutes(router: Router, deps: ShoppingListsControllerDependencies): void {
    const controller = new ShoppingListsController(deps);
    router
        .route(SHOPPING_LIST_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${SHOPPING_LIST_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${SHOPPING_LIST_PATH}/:id/items`)
        .get(requirePermission(RESOURCE_READ), noStore, controller.listItems)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.addItem)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${SHOPPING_LIST_PATH}/:id/items/:itemId/comprar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.purchaseItem)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
