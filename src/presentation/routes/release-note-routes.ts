import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ReleaseNoteController } from "../controllers/release-note-controller.js";
import type { ReleaseNoteControllerDependencies } from "../controllers/release-note-controller.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RELEASE_NOTES_READ, RELEASE_NOTES_MANAGE } = Permission;

export const RELEASE_NOTES_PATH = "/api/v1/novedades";

export function addReleaseNoteRoutes(router: Router, deps: ReleaseNoteControllerDependencies): void {
    const controller = new ReleaseNoteController(deps);
    const managed = `${RELEASE_NOTES_PATH}/gestion`;
    router
        .route(RELEASE_NOTES_PATH)
        .get(requirePermission(RELEASE_NOTES_READ), controller.list)
        .all(requirePermission(RELEASE_NOTES_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${RELEASE_NOTES_PATH}/pendientes`)
        .get(requirePermission(RELEASE_NOTES_READ), rejectUnknownQuery, controller.pending)
        .all(requirePermission(RELEASE_NOTES_READ), methodNotAllowed("GET", "HEAD"));
    router
        .route(`${RELEASE_NOTES_PATH}/vista`)
        .put(requirePermission(RELEASE_NOTES_READ), rejectUnknownQuery, controller.markSeen)
        .all(requirePermission(RELEASE_NOTES_READ), methodNotAllowed("PUT"));
    router
        .route(managed)
        .get(requirePermission(RELEASE_NOTES_MANAGE), controller.listManaged)
        .post(requirePermission(RELEASE_NOTES_MANAGE), rejectUnknownQuery, controller.create)
        .all(requirePermission(RELEASE_NOTES_MANAGE), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route(`${managed}/:id`)
        .patch(requirePermission(RELEASE_NOTES_MANAGE), rejectUnknownQuery, controller.update)
        .delete(requirePermission(RELEASE_NOTES_MANAGE), rejectUnknownQuery, controller.remove)
        .all(requirePermission(RELEASE_NOTES_MANAGE), methodNotAllowed("PATCH", "DELETE"));
}
