import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { AuditLogsController } from "../controllers/audit-logs-controller.js";
import type { AuditLogsControllerDependencies } from "../controllers/audit-logs-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

const { AUDIT_READ } = Permission;

export const AUDIT_LOG_BASE = "/api/v1/audit-logs";

export function addAuditLogRoutes(router: Router, deps: AuditLogsControllerDependencies): void {
    const controller = new AuditLogsController(deps);
    router
        .route(AUDIT_LOG_BASE)
        .get(requirePermission(AUDIT_READ), noStore, controller.list)
        .all(requirePermission(AUDIT_READ), methodNotAllowed("GET", "HEAD"));
}
