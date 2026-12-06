import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { HouseholdSummaryController } from "../controllers/household-summary-controller.js";
import type { HouseholdSummaryControllerDependencies } from "../controllers/household-summary-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

const { RESOURCE_READ } = Permission;

// Sin validar el UUID, igual que /balances: un id mal formado se trata como un hogar que no existe (403 o 404).
export function addHouseholdSummaryRoutes(router: Router, deps: HouseholdSummaryControllerDependencies): void {
    const controller = new HouseholdSummaryController(deps);
    router
        .route("/api/v1/grupos/:id/resumen")
        .get(requirePermission(RESOURCE_READ), noStore, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
