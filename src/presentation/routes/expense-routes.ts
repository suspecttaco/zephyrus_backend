import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ExpensesController } from "../controllers/expenses-controller.js";
import type { ExpensesControllerDependencies } from "../controllers/expenses-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const EXPENSE_PATHS = [
    { path: "/api/v1/gastos", split: "repartir" },
    { path: "/api/v1/expenses", split: "split" },
] as const;

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas vea ambos prefijos.
export function addExpenseRoutes(router: Router, deps: ExpensesControllerDependencies): void {
    const controller = new ExpensesController(deps);
    for (const { path, split } of EXPENSE_PATHS) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, controller.list)
            .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
        // Antes de /:id: si no, el segmento del reparto se leería como un id.
        router
            .route(`${path}/${split}`)
            .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.split)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
        router
            .route(`${path}/:id`)
            .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
            .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
            .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.remove)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
    }
}
