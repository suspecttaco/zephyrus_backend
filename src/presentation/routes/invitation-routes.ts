import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { InvitationsController } from "../controllers/invitations-controller.js";
import type { InvitationsControllerDependencies } from "../controllers/invitations-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

// El código viaja solo en el cuerpo: en una ruta o consulta quedaría en los logs.
export function addInvitationRoutes(router: Router, deps: InvitationsControllerDependencies): void {
    const invitations = new InvitationsController(deps);
    router
        .route("/api/v1/grupohogares/:id/invitaciones")
        .get(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, invitations.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, invitations.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/grupohogares/:id/invitaciones/:invitationId")
        .delete(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, invitations.revoke)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("DELETE"));
    router
        .route("/api/v1/invitaciones/consultar")
        .post(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, invitations.preview)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
    router
        .route("/api/v1/invitaciones/aceptar")
        .post(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, invitations.accept)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("POST"));
}
