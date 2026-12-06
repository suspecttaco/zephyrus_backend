import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { GroupsController } from "../controllers/groups-controller.js";
import type { GroupsControllerDependencies } from "../controllers/groups-controller.js";
import { MembersController } from "../controllers/members-controller.js";
import type { MembersControllerDependencies } from "../controllers/members-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN } = Permission;

// Sin validar el UUID: un id que no es UUID da 404 (o 403), no 400, porque un id mal formado se trata como un recurso que no existe.
export function addGroupRoutes(
    router: Router,
    deps: GroupsControllerDependencies & MembersControllerDependencies,
): void {
    const groups = new GroupsController(deps);
    const members = new MembersController(deps);
    router
        .route("/api/v1/grupohogares")
        .get(requirePermission(RESOURCE_READ), noStore, groups.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, groups.create)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/grupohogares/:id")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, groups.get)
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, groups.update)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, groups.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "PATCH", "DELETE"));
    router
        .route("/api/v1/grupohogares/:id/miembros")
        .get(requirePermission(RESOURCE_READ), noStore, rejectUnknownQuery, members.list)
        .post(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, members.add)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("GET", "HEAD", "POST"));
    router
        .route("/api/v1/grupohogares/:id/miembros/:usuarioId")
        .patch(requirePermission(RESOURCE_WRITE_OWN), noStore, rejectUnknownQuery, members.updateRole)
        .delete(requirePermission(RESOURCE_WRITE_OWN), rejectUnknownQuery, members.remove)
        .all(requirePermission(RESOURCE_READ), methodNotAllowed("PATCH", "DELETE"));
}
