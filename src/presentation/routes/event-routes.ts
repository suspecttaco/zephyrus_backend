import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { EventsController } from "../controllers/events-controller.js";
import type { EventsControllerDependencies } from "../controllers/events-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";

const { RESOURCE_READ } = Permission;

export const EVENT_BASE = "/api/v1/eventos";

export function addEventRoutes(router: Router, deps: EventsControllerDependencies): void {
    const controller = new EventsController(deps);
    router
        .route(EVENT_BASE)
        .get(requirePermission(RESOURCE_READ), noStore, controller.list)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD"));
}
