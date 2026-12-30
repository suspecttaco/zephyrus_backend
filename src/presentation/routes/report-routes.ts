import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ReportsController } from "../controllers/reports-controller.js";
import type { ReportsControllerDependencies } from "../controllers/reports-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ } = Permission;

export function addReportRoutes(router: Router, deps: ReportsControllerDependencies): void {
    const controller = new ReportsController(deps);
    addReportExportRoutes(router, controller);
    addPersonalReportRoutes(router, controller);
    const routes = [
        ["/api/v1/reportes/balance", controller.balance],
        ["/api/v1/reportes/distribucion-gastos", controller.distribution],
        ["/api/v1/reportes/gasto-vs-presupuesto", controller.budget],
        ["/api/v1/reportes/analitica", controller.analytics],
        ["/api/v1/reportes/mensual", controller.monthly],
    ] as const;
    for (const [path, handler] of routes) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, handler)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    }
}

function addPersonalReportRoutes(router: Router, controller: ReportsController): void {
    const routes = [
        ["/api/v1/reportes/personal/balance", [rejectUnknownQuery, controller.personalBalance]],
        ["/api/v1/reportes/personal/distribucion-gastos", [controller.personalDistribution]],
    ] as const;
    for (const [path, handlers] of routes) {
        router
            .route(path)
            .get(requirePermission(RESOURCE_READ), noStore, ...handlers)
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    }
}

// HEAD se rechaza antes de GET: Express lo enrutaría al manejador de GET, que generaría el archivo para descartarlo.
const exportRoutes = [
    ["/api/v1/reportes/exportar/excel", "exportExcel"],
    ["/api/v1/reportes/exportar/pdf", "exportPdf"],
    ["/api/v1/reportes/exportar/csv", "exportCsv"],
] as const;

function addReportExportRoutes(router: Router, controller: ReportsController): void {
    for (const [path, action] of exportRoutes) {
        router
            .route(path)
            .head(requirePermission(RESOURCE_READ), methodNotAllowed("GET"))
            .get(requirePermission(RESOURCE_READ), noStore, controller[action])
            .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET"));
    }
}
