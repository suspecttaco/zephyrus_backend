import type { Router } from "express";
import { Permission } from "../../domain/permissions.js";
import { requirePermission } from "../authorization.js";
import { AccountRecoveryController, AccountSecurityController } from "../controllers/account-recovery-controller.js";
import type {
    AccountRecoveryControllerDependencies,
    AccountSecurityControllerDependencies,
} from "../controllers/account-recovery-controller.js";
import { EmailChangeController, OwnEmailChangeController } from "../controllers/support-controller.js";
import type {
    EmailChangeControllerDependencies,
    OwnEmailChangeControllerDependencies,
} from "../controllers/support-controller.js";
import { noStore } from "../http.js";
import { methodNotAllowed } from "../method-not-allowed.js";
import { rejectUnknownQuery } from "../query-guard.js";

export function addAccountRecoveryRoutes(router: Router, deps: AccountRecoveryControllerDependencies): void {
    const controller = new AccountRecoveryController(deps);
    router
        .route("/api/v1/auth/email-verification/confirm")
        .post(noStore, rejectUnknownQuery, controller.confirmEmail)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/password-recovery")
        .post(noStore, rejectUnknownQuery, controller.requestPasswordRecovery)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/password-recovery/confirm")
        .post(noStore, rejectUnknownQuery, controller.resetPassword)
        .all(methodNotAllowed("POST"));
}

export function addAccountSecurityRoutes(router: Router, deps: AccountSecurityControllerDependencies): void {
    const controller = new AccountSecurityController(deps);
    const guard = requirePermission(Permission.PROFILE_READ);
    router
        .route("/api/v1/auth/email-verification")
        .post(guard, noStore, rejectUnknownQuery, controller.requestEmailVerification)
        .all(guard, methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/change-code")
        .post(guard, noStore, rejectUnknownQuery, controller.requestChangeCode)
        .all(guard, methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/account-deletion")
        .get(guard, noStore, rejectUnknownQuery, controller.previewAccountDeletion)
        .post(guard, noStore, rejectUnknownQuery, controller.deleteAccount)
        .all(guard, methodNotAllowed("GET", "POST"));
    router
        .route("/api/v1/auth/password")
        .post(guard, noStore, rejectUnknownQuery, controller.changePassword)
        .all(guard, methodNotAllowed("POST"));
}

export function addEmailChangeRoutes(router: Router, deps: EmailChangeControllerDependencies): void {
    const controller = new EmailChangeController(deps);
    router
        .route("/api/v1/auth/email-change/confirm")
        .post(noStore, rejectUnknownQuery, controller.confirm)
        .all(methodNotAllowed("POST"));
    router
        .route("/api/v1/auth/email-change/cancel")
        .post(noStore, rejectUnknownQuery, controller.cancel)
        .all(methodNotAllowed("POST"));
}

export function addOwnEmailChangeRoutes(router: Router, deps: OwnEmailChangeControllerDependencies): void {
    const controller = new OwnEmailChangeController(deps);
    const guard = requirePermission(Permission.PROFILE_READ);
    router
        .route("/api/v1/auth/email-change")
        .get(guard, noStore, rejectUnknownQuery, controller.get)
        .delete(guard, noStore, rejectUnknownQuery, controller.cancel)
        .all(guard, methodNotAllowed("GET", "HEAD", "DELETE"));
}
