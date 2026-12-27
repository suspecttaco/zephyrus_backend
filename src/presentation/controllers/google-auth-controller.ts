import type { Request, RequestHandler, Response } from "express";
import { log } from "../../application/logging/logger.js";
import type { SessionIssuer } from "../../application/session-issuer.js";
import type { GetAuthMethods } from "../../application/use-cases/google/get-auth-methods.js";
import type { GoogleRejection, SignInWithGoogle } from "../../application/use-cases/google/sign-in-with-google.js";
import type { StartGoogleFlow } from "../../application/use-cases/google/start-google-flow.js";
import { NotFoundError } from "../../domain/errors.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { clearGoogleFlowCookie, readGoogleFlowCookie, setGoogleFlowCookie } from "../google-flow-cookie.js";
import { asyncHandler } from "../http.js";
import { setRefreshCookie } from "../refresh-cookie.js";

export interface GoogleAuthControllerDependencies {
    // Ausente cuando Google no está configurado.
    google?: {
        start: StartGoogleFlow;
        signIn: SignInWithGoogle;
        sessionIssuer: SessionIssuer;
        publicUrl: string;
        cookieSecure: boolean;
    };
}

type Result = { ok: true; created: boolean } | { ok: false; error: GoogleRejection };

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
        let result: Result;
        try {
            const outcome = await google.signIn.execute({
                sealedFlow: readGoogleFlowCookie(req),
                state: req.query.state,
                code: req.query.code,
                error: req.query.error,
                ...requestOrigin(req),
            });
            if (outcome.kind === "rejected") {
                result = { ok: false, error: outcome.code };
            } else {
                const session = await google.sessionIssuer.issue(outcome.user);
                setRefreshCookie(res, session.refreshToken, session.refreshExpiresIn, google.cookieSecure);
                result = { ok: true, created: outcome.created };
            }
        } catch (error) {
            log.warn("google_sign_in_failed", { error: error instanceof Error ? error.name : "UnknownError" });
            result = { ok: false, error: "google_fallo" };
        }
        const query = result.ok ? `resultado=ok${result.created ? "&nuevo=1" : ""}` : `error=${result.error}`;
        redirect(res, `${google.publicUrl}/acceso/google?${query}`);
    });

    private configured(): NonNullable<GoogleAuthControllerDependencies["google"]> {
        if (!this.deps.google) throw new NotFoundError("google sign in is not configured");
        return this.deps.google;
    }
}

export class AuthMethodsController {
    constructor(private readonly getAuthMethods: GetAuthMethods) {}

    methods = asyncHandler(async (req: Request, res: Response) => {
        const { ownerUserId } = getAuthenticatedContext(req);
        res.status(200).json(await this.getAuthMethods.execute({ userId: ownerUserId }));
    });
}

function redirect(res: Response, location: string): void {
    res.status(303).location(location).end();
}
