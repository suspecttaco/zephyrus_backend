import type { Request, RequestHandler, Response } from "express";
import { log } from "../../application/logging/logger.js";
import type { SessionIssuer } from "../../application/session-issuer.js";
import type { GetAuthMethods } from "../../application/use-cases/google/get-auth-methods.js";
import type { CompleteGoogleReturn } from "../../application/use-cases/google/complete-google-return.js";
import type { RequestGoogleLink } from "../../application/use-cases/google/request-google-link.js";
import type { GoogleRejection } from "../../application/use-cases/google/sign-in-with-google.js";
import type { UnlinkGoogle } from "../../application/use-cases/google/unlink-google.js";
import type { StartGoogleFlow } from "../../application/use-cases/google/start-google-flow.js";
import { NotFoundError } from "../../domain/errors.js";
import { getAuthenticatedContext, getAuthenticatedSession } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { clearGoogleFlowCookie, readGoogleFlowCookie, setGoogleFlowCookie } from "../google-flow-cookie.js";
import { asyncHandler } from "../http.js";
import { setRefreshCookie } from "../refresh-cookie.js";
import { parseBody } from "../request-validation.js";
import { googleLinkSchema, googleUnlinkSchema } from "../schemas/auth-schemas.js";

export interface GoogleAuthControllerDependencies {
    // Ausente cuando Google no está configurado.
    google?: {
        start: StartGoogleFlow;
        complete: CompleteGoogleReturn;
        sessionIssuer: SessionIssuer;
        publicUrl: string;
        cookieSecure: boolean;
    };
}

const loginFailure = (code: GoogleRejection): string => `/acceso/google?error=${code}`;

export class GoogleAuthController {
    constructor(private readonly deps: GoogleAuthControllerDependencies) {}

    providers = (_req: Request, res: Response): void => {
        res.status(200).json({ google: this.deps.google !== undefined });
    };

    requireConfigured: RequestHandler = (_req, _res, next) => {
        if (this.deps.google) next();
        else next(new NotFoundError("google sign in is not configured"));
    };

    start = (_req: Request, res: Response): void => {
        const google = this.configured();
        const { authorizationUrl, sealedFlow } = google.start.execute();
        setGoogleFlowCookie(res, sealedFlow, google.cookieSecure);
        redirect(res, authorizationUrl);
    };

    // Es una navegación del navegador: pase lo que pase acaba en una página de la aplicación, nunca en un JSON de error.
    callback = asyncHandler(async (req: Request, res: Response) => {
        const google = this.configured();
        clearGoogleFlowCookie(res, google.cookieSecure);
        let location: string;
        try {
            const returned = await google.complete.execute({
                sealedFlow: readGoogleFlowCookie(req),
                state: req.query.state,
                code: req.query.code,
                error: req.query.error,
                ...requestOrigin(req),
            });
            if (returned.intent === "link") {
                location = `/perfil?google=${returned.result}`;
            } else if (returned.outcome.kind === "rejected") {
                location = loginFailure(returned.outcome.code);
            } else {
                const session = await google.sessionIssuer.issue(returned.outcome.user);
                setRefreshCookie(res, session.refreshToken, session.refreshExpiresIn, google.cookieSecure);
                location = `/acceso/google?resultado=ok${returned.outcome.created ? "&nuevo=1" : ""}`;
            }
        } catch (error) {
            log.warn("google_sign_in_failed", { error: error instanceof Error ? error.name : "UnknownError" });
            location = loginFailure("google_fallo");
        }
        redirect(res, `${google.publicUrl}${location}`);
    });

    private configured(): NonNullable<GoogleAuthControllerDependencies["google"]> {
        if (!this.deps.google) throw new NotFoundError("google sign in is not configured");
        return this.deps.google;
    }
}

export interface AccountGoogleControllerDependencies {
    getAuthMethods: GetAuthMethods;
    unlinkGoogle: UnlinkGoogle;
    google?: { requestLink: RequestGoogleLink; cookieSecure: boolean };
}

export class AccountGoogleController {
    constructor(private readonly deps: AccountGoogleControllerDependencies) {}

    methods = asyncHandler(async (req: Request, res: Response) => {
        const { ownerUserId } = getAuthenticatedContext(req);
        res.status(200).json(await this.deps.getAuthMethods.execute({ userId: ownerUserId }));
    });

    // El cuerpo se valida antes que la configuración, como la consulta de start.
    link = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(googleLinkSchema, req.body);
        if (!this.deps.google) throw new NotFoundError("google sign in is not configured");
        const { requestLink, cookieSecure } = this.deps.google;
        const { authorizationUrl, sealedFlow } = await requestLink.execute({
            userId: getAuthenticatedContext(req).ownerUserId,
            tokenId: getAuthenticatedSession(req).tokenId,
            currentPassword: body.currentPassword,
            ...requestOrigin(req),
        });
        setGoogleFlowCookie(res, sealedFlow, cookieSecure);
        res.status(200).json({ authorizationUrl });
    });

    unlink = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(googleUnlinkSchema, req.body ?? {});
        await this.deps.unlinkGoogle.execute({
            userId: getAuthenticatedContext(req).ownerUserId,
            currentPassword: body.currentPassword,
            ...requestOrigin(req),
        });
        res.status(204).end();
    });
}

function redirect(res: Response, location: string): void {
    res.status(303).location(location).end();
}
