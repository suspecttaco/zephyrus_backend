import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { BudgetsController } from "../controllers/budgets-controller.js";
import type { BudgetsControllerDependencies } from "../controllers/budgets-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const BUDGET_PATHS = ["/api/v1/presupuestos", "/api/v1/budgets"] as const;

// El permiso global de alta es el mismo que usa authorizeInGroup para gestionar un hogar; el rol de administrador del
// hogar lo exige CreateBudget.
export function addBudgetRoutes(router: Router, deps: BudgetsControllerDependencies): void {
    const controller = new BudgetsController(deps);
    for (const path of BUDGET_PATHS) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, controller.list)
            .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    }
}
