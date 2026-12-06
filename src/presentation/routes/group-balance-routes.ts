import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { GroupBalanceController } from "../controllers/group-balance-controller.js";
import type { GroupBalanceControllerDependencies } from "../controllers/group-balance-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ } = Permission;

// Sin validar el UUID, igual que group-routes: un id mal formado se trata como un hogar que no existe (403 o 404).
export function addGroupBalanceRoutes(router: Router, deps: GroupBalanceControllerDependencies): void {
    const controller = new GroupBalanceController(deps);
    router
        .route("/api/v1/grupos/:id/balance")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/grupos/:id/balances")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.balances)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/grupos/:id/deudas")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.debts)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/grupos/:id/libreta")
        .get(requirePermission(RESOURCE_READ), noStore, controller.ledger)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
