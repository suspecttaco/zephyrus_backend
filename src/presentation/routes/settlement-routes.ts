import type { Router } from "express";
import { SettlementStatus } from "../../domain/enums.js";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { SettlementsController } from "../controllers/settlements-controller.js";
import type { SettlementsControllerDependencies } from "../controllers/settlements-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const SETTLEMENT_PATHS = ["/api/v1/liquidacionpagos", "/api/v1/liquidaciones"] as const;

export const SETTLEMENT_TRANSITION_ROUTES: readonly (readonly [string, SettlementStatus])[] = [
    ["calculada_pendiente", SettlementStatus.CALCULATED_PENDING],
    ["notificada", SettlementStatus.NOTIFIED],
    ["pagada_en_revision", SettlementStatus.PAID_UNDER_REVIEW],
    ["verificada_liquidada", SettlementStatus.VERIFIED_SETTLED],
    ["anulada", SettlementStatus.CANCELLED],
];

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas vea ambas.
export function addSettlementRoutes(router: Router, deps: SettlementsControllerDependencies): void {
    const controller = new SettlementsController(deps);
    // Antes de `/:id`: de lo contrario `saldar` se interpretaría como un id.
    router
        .route("/api/v1/liquidaciones/saldar")
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.settle)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    for (const path of SETTLEMENT_PATHS) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, controller.list)
            .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
        router
            .route(`${path}/:id`)
            .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
            .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.update)
            .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, controller.remove)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
        for (const [suffix, target] of SETTLEMENT_TRANSITION_ROUTES) {
            router
                .route(`${path}/:id/${suffix}`)
                .patch(
                    requirePermission(RESOURCE_WRITE_OWN),
                    noStore,
                    rejectUnknownQuery,
                    controller.transitionTo(target),
                )
                .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
        }
        router
            .route(`${path}/:id/estado`)
            .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.changeStatus)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
        router
            .route(`${path}/:id/historial`)
            .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.history)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    }
}
