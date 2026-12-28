import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { AccountGoogleController, GoogleAuthController } from "../controllers/google-auth-controller.js";
import type {
    AccountGoogleControllerDependencies,
    GoogleAuthControllerDependencies,
} from "../controllers/google-auth-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export function addGoogleAuthRoutes(router: Router, deps: GoogleAuthControllerDependencies): void {
    const controller = new GoogleAuthController(deps);
    router
        .route("/api/v1/auth/providers")
        .get(noStore, rejectUnknownQuery, controller.providers)
        .all(methodNotAllowed("GET"));
    router
        .route("/api/v1/auth/google/start")
        .get(noStore, rejectUnknownQuery, controller.requireConfigured, controller.start)
        .all(methodNotAllowed("GET"));
    // Sin rejectUnknownQuery: Google añade parámetros propios al retorno.
    router
        .route("/api/v1/auth/google/callback")
        .get(noStore, controller.requireConfigured, controller.callback)
        .all(methodNotAllowed("GET"));
}

export function addAccountGoogleRoutes(router: Router, deps: AccountGoogleControllerDependencies): void {
    const controller = new AccountGoogleController(deps);
    const guard = requirePermission(Permission.PROFILE_READ);
    router
        .route("/api/v1/auth/methods")
        .get(guard, noStore, rejectUnknownQuery, controller.methods)
        .all(guard, methodNotAllowed("GET"));
    router
        .route("/api/v1/auth/google/link")
        .post(guard, noStore, rejectUnknownQuery, controller.link)
        .all(guard, methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/google/unlink")
        .post(guard, noStore, rejectUnknownQuery, controller.unlink)
        .all(guard, methodNotAllowed("POST"));
}
