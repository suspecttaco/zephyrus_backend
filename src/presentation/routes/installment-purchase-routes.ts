import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { InstallmentPurchasesController } from "../controllers/installment-purchases-controller.js";
import type { InstallmentPurchasesControllerDependencies } from "../controllers/installment-purchases-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const INSTALLMENT_PURCHASE_PATH = "/api/v1/compras-plazos";

// Cada ruta se registra por separado (no con un arreglo de Express) para que el recorrido de rutas las vea una a una.
export function addInstallmentPurchaseRoutes(router: Router, deps: InstallmentPurchasesControllerDependencies): void {
    const controller = new InstallmentPurchasesController(deps);
    router
        .route(INSTALLMENT_PURCHASE_PATH)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/resumen`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.summary)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/simular`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.preview)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id/fecha-asiento`)
        .put(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.changePostingDate)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PUT"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id/fecha-asiento/simular`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.previewPostingDate)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id/pagar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.pay)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id/adelantar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.advance)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route(`${INSTALLMENT_PURCHASE_PATH}/:id/cancelar`)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.cancel)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route("/api/v1/installment-purchases/:id/cancel")
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.cancel)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
