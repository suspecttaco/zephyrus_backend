import type { Request, Response } from "express";
import type { SessionIssuer } from "../../application/session-issuer.js";
import type { DeleteOwnAccount } from "../../application/use-cases/account-recovery/delete-own-account.js";
import type { GetAccountDeletionPreview } from "../../application/use-cases/account-recovery/get-account-deletion-preview.js";
import type { ChangePassword } from "../../application/use-cases/account-recovery/change-password.js";
import type { RequestChangeCode } from "../../application/use-cases/account-recovery/request-change-code.js";
import type { ConfirmEmail } from "../../application/use-cases/account-recovery/confirm-email.js";
import type { RequestEmailVerification } from "../../application/use-cases/account-recovery/request-email-verification.js";
import type { RequestPasswordRecovery } from "../../application/use-cases/account-recovery/request-password-recovery.js";
import type { ResetPassword } from "../../application/use-cases/account-recovery/reset-password.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { clearRefreshCookie, readRefreshCookie } from "../refresh-cookie.js";
import {
    accountDeletionSchema,
    changeCodeSchema,
    changePasswordSchema,
    emailConfirmationSchema,
    emailVerificationRequestSchema,
    passwordRecoverySchema,
    passwordResetSchema,
} from "../schemas/auth-schemas.js";
import { sendSession } from "../session-response.js";

export interface AccountRecoveryControllerDependencies {
    confirmEmail: ConfirmEmail;
    requestPasswordRecovery: RequestPasswordRecovery;
    resetPassword: ResetPassword;
}

export interface AccountSecurityControllerDependencies {
    requestEmailVerification: RequestEmailVerification;
    requestChangeCode: RequestChangeCode;
    changePassword: ChangePassword;
    getAccountDeletionPreview: GetAccountDeletionPreview;
    deleteOwnAccount: DeleteOwnAccount;
    sessionIssuer: SessionIssuer;
    cookieSecure: boolean;
}

export class AccountRecoveryController {
    constructor(private readonly deps: AccountRecoveryControllerDependencies) {}

    confirmEmail = asyncHandler(async (req: Request, res: Response) => {
        const { token } = parseBody(emailConfirmationSchema, req.body);
        await this.deps.confirmEmail.execute({ token, ...requestOrigin(req) });
        res.status(204).end();
    });

    requestPasswordRecovery = asyncHandler(async (req: Request, res: Response) => {
        const { email } = parseBody(passwordRecoverySchema, req.body);
        await this.deps.requestPasswordRecovery.execute({ email, ...requestOrigin(req) });
        res.status(202).end();
    });

    resetPassword = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(passwordResetSchema, req.body);
        await this.deps.resetPassword.execute({ ...body, ...requestOrigin(req) });
        res.status(204).end();
    });
}

export class AccountSecurityController {
    constructor(private readonly deps: AccountSecurityControllerDependencies) {}

    requestEmailVerification = asyncHandler(async (req: Request, res: Response) => {
        parseBody(emailVerificationRequestSchema, req.body ?? {});
        const { ownerUserId } = getAuthenticatedContext(req);
        await this.deps.requestEmailVerification.execute({ userId: ownerUserId, ...requestOrigin(req) });
        res.status(202).end();
    });

    requestChangeCode = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(changeCodeSchema, req.body);
        const { ownerUserId } = getAuthenticatedContext(req);
        const requested = await this.deps.requestChangeCode.execute({
            userId: ownerUserId,
            ...body,
            ...requestOrigin(req),
        });
        res.status(requested ? 202 : 204).end();
    });

    changePassword = asyncHandler(async (req: Request, res: Response) => {
        const { refreshTransport, ...passwords } = parseBody(changePasswordSchema, req.body);
        const { ownerUserId } = getAuthenticatedContext(req);
        const user = await this.deps.changePassword.execute({
            userId: ownerUserId,
            ...passwords,
            ...requestOrigin(req),
        });
        const session = await this.deps.sessionIssuer.issue(user);
        sendSession(res.status(200), user, session, refreshTransport ?? "body", this.deps.cookieSecure);
    });

    previewAccountDeletion = asyncHandler(async (req: Request, res: Response) => {
        const { ownerUserId } = getAuthenticatedContext(req);
        res.status(200).json(await this.deps.getAccountDeletionPreview.execute({ userId: ownerUserId }));
    });

    deleteAccount = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(accountDeletionSchema, req.body);
        const { ownerUserId } = getAuthenticatedContext(req);
        await this.deps.deleteOwnAccount.execute({ userId: ownerUserId, ...body, ...requestOrigin(req) });
        if (readRefreshCookie(req).kind !== "absent") clearRefreshCookie(res, this.deps.cookieSecure);
        res.status(204).end();
    });
}
