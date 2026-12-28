import type { Request, Response } from "express";
import type { CancelEmailChange } from "../../application/use-cases/support/cancel-email-change.js";
import type { ConfirmEmailChange } from "../../application/use-cases/support/confirm-email-change.js";
import type { GetOwnEmailChange } from "../../application/use-cases/support/get-own-email-change.js";
import type { GetSupportAccount } from "../../application/use-cases/support/get-support-account.js";
import type { ListSupportRequests } from "../../application/use-cases/support/list-support-requests.js";
import type { RequestEmailChange } from "../../application/use-cases/support/request-email-change.js";
import type { SendSupportPasswordLink } from "../../application/use-cases/support/send-support-password-link.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import {
    emailChangeTokenSchema,
    supportEmailChangeSchema,
    supportListQuerySchema,
    supportPasswordLinkSchema,
} from "../schemas/support-schemas.js";
import { serializePage, serializeSupportAccount, serializeSupportRequest } from "../serializers.js";

export interface SupportControllerDependencies {
    getSupportAccount: GetSupportAccount;
    listSupportRequests: ListSupportRequests;
    sendPasswordLink: SendSupportPasswordLink;
    requestEmailChange: RequestEmailChange;
    cancelEmailChange: CancelEmailChange;
}

export interface EmailChangeControllerDependencies {
    confirmEmailChange: ConfirmEmailChange;
    cancelEmailChange: CancelEmailChange;
}

export interface OwnEmailChangeControllerDependencies {
    getOwnEmailChange: GetOwnEmailChange;
    cancelEmailChange: CancelEmailChange;
}

export class SupportController {
    constructor(private readonly deps: SupportControllerDependencies) {}

    getAccount = asyncHandler(async (req: Request, res: Response) => {
        const view = await this.deps.getSupportAccount.execute({
            context: getAuthenticatedContext(req),
            userId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeSupportAccount(view));
    });

    sendPasswordLink = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { reason } = parseBody(supportPasswordLinkSchema, req.body);
        const view = await this.deps.sendPasswordLink.execute({
            context,
            userId: routeParams(idParams, req).id,
            reason,
        });
        res.status(202).json(serializeSupportRequest(view));
    });

    requestEmailChange = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { newEmail, reason, currentPassword } = parseBody(supportEmailChangeSchema, req.body);
        const view = await this.deps.requestEmailChange.execute({
            context,
            userId: routeParams(idParams, req).id,
            newEmail,
            reason,
            currentPassword,
            ...requestOrigin(req),
        });
        res.status(201).json(serializeSupportRequest(view));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, usuarioId, estado } = parseSearchQuery(supportListQuerySchema, req.query);
        const result = await this.deps.listSupportRequests.execute({
            context,
            query: { page, limit, userId: usuarioId, status: estado },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeSupportRequest));
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        await this.deps.cancelEmailChange.byAdmin({
            context: getAuthenticatedContext(req),
            requestId: routeParams(idParams, req).id,
        });
        res.status(204).end();
    });
}

export class EmailChangeController {
    constructor(private readonly deps: EmailChangeControllerDependencies) {}

    confirm = asyncHandler(async (req: Request, res: Response) => {
        const { token } = parseBody(emailChangeTokenSchema, req.body);
        const { appliesAt } = await this.deps.confirmEmailChange.execute({ token, ...requestOrigin(req) });
        res.status(200).json({ appliesAt: appliesAt?.toISOString() ?? null });
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        const { token } = parseBody(emailChangeTokenSchema, req.body);
        await this.deps.cancelEmailChange.byToken({ token, ...requestOrigin(req) });
        res.status(204).end();
    });
}

export class OwnEmailChangeController {
    constructor(private readonly deps: OwnEmailChangeControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const { ownerUserId } = getAuthenticatedContext(req);
        const pending = await this.deps.getOwnEmailChange.execute({ userId: ownerUserId });
        res.status(200).json({
            pending: pending && {
                ...pending,
                appliesAt: pending.appliesAt?.toISOString() ?? null,
                createdAt: pending.createdAt.toISOString(),
            },
        });
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.cancelEmailChange.byUser({
            userId: context.ownerUserId,
            ipAddress: context.ipAddress ?? null,
        });
        res.status(204).end();
    });
}
