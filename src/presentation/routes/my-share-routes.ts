import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { MyShareController } from "../controllers/my-share-controller.js";
import type { MyShareControllerDependencies } from "../controllers/my-share-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ } = Permission;

// Sin validar el UUID, igual que group-balance-routes: un id mal formado se trata como un hogar que no existe (403 o 404).
export function addMyShareRoutes(router: Router, deps: MyShareControllerDependencies): void {
    const controller = new MyShareController(deps);
    router
        .route("/api/v1/grupos/:id/mi-parte")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.summary)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route("/api/v1/grupos/:id/mi-parte/detalle")
        .get(requirePermission(RESOURCE_READ), noStore, controller.detail)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
