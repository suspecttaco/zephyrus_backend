import type { Router } from "express";
import { AuthController } from "../controllers/auth-controller.js";
import type { AuthControllerDependencies } from "../controllers/auth-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export function addAuthRoutes(router: Router, deps: AuthControllerDependencies): void {
    const controller = new AuthController(deps);
    router
        .route("/api/v1/auth/register")
        .post(noStore, rejectUnknownQuery, controller.register)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/login")
        .post(noStore, rejectUnknownQuery, controller.login)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/refresh-token")
        .post(noStore, rejectUnknownQuery, controller.refresh)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/refresh-token/revoke")
        .post(noStore, rejectUnknownQuery, controller.revoke)
        .all(methodNotAllowed("POST"));
}
