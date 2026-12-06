import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { NotificationsController } from "../controllers/notifications-controller.js";
import type { NotificationsControllerDependencies } from "../controllers/notifications-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

export const NOTIFICATION_BASE = "/api/v1/notificaciones";

// Las rutas estáticas van antes de `/:id`; de lo contrario `unread-count` y `leidas` se interpretarían como un id.
export function addNotificationRoutes(router: Router, deps: NotificationsControllerDependencies): void {
    const controller = new NotificationsController(deps);
    router
        .route(NOTIFICATION_BASE)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${NOTIFICATION_BASE}/unread-count`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.unreadCount)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${NOTIFICATION_BASE}/leidas`)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.markAllRead)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
    router
        .route(`${NOTIFICATION_BASE}/:id`)
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, controller.get)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${NOTIFICATION_BASE}/:id/leida`)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, controller.markRead)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH"));
}
