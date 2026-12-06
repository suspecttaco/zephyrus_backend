import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { ProfileController } from "../controllers/profile-controller.js";
import type { ProfileControllerDependencies } from "../controllers/profile-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export function addProfileRoutes(router: Router, deps: ProfileControllerDependencies): void {
    const controller = new ProfileController(deps);
    router
        .route("/api/v1/auth/me")
        .get(requirePermission(Permission.PROFILE_READ), noStore, rejectUnknownQuery, controller.me)
        .all(requirePermission(Permission.PROFILE_READ), methodNotAllowed("GET", "HEAD"));
}
