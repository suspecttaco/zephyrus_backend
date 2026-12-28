import type { Request, Response } from "express";
import type { AuditedLogin } from "../../application/audited-login.js";
import type { AuditedRefresh } from "../../application/audited-refresh.js";
import type { AuditedRegisterUser } from "../../application/audited-register-user.js";
import type { RegisterThrottle } from "../../application/register-throttle.js";
import type { SessionIssuer } from "../../application/session-issuer.js";
import type { RevokeSession } from "../../application/use-cases/auth/revoke-session.js";
import { BusinessConflictError, TooManyAttemptsError, UnauthenticatedError } from "../../domain/errors.js";
import { normalizeIp } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { requestOrigin } from "../client-origin.js";
import { clearRefreshCookie } from "../refresh-cookie.js";
import { requireJsonForRefresh, resolveRefreshToken } from "../refresh-token-source.js";
import { parseBody } from "../request-validation.js";
import { loginRequestSchema, refreshSchema, registerRequestSchema, revokeSchema } from "../schemas/auth-schemas.js";
import { sendSession } from "../session-response.js";

export interface AuthControllerDependencies {
    registerUser: AuditedRegisterUser;
    loginUser: AuditedLogin;
    sessionIssuer: SessionIssuer;
    refreshSession: AuditedRefresh;
    revokeSession: RevokeSession;
    cookieSecure: boolean;
    registerThrottle?: RegisterThrottle;
}

export class AuthController {
    constructor(private readonly deps: AuthControllerDependencies) {}

    register = asyncHandler(async (req: Request, res: Response) => {
        const { refreshTransport, ...credentials } = parseBody(registerRequestSchema, req.body);
        await this.consumeRegisterQuota(req);
        const origin = requestOrigin(req);
        const user = await this.deps.registerUser.execute({ ...credentials, origin, ipAddress: origin.ipAddress });
        const session = await this.deps.sessionIssuer.issue(user);
        sendSession(res.status(201), user, session, refreshTransport ?? "body", this.deps.cookieSecure);
    });

    private async consumeRegisterQuota(req: Request): Promise<void> {
        const ip = (req.ip ?? "unknown").replace(/^::ffff:/, "");
        const retryAfter = (await this.deps.registerThrottle?.consume(ip)) ?? 0;
        if (retryAfter > 0) throw new TooManyAttemptsError(retryAfter);
    }

    login = asyncHandler(async (req: Request, res: Response) => {
        const { refreshTransport, ...credentials } = parseBody(loginRequestSchema, req.body);
        const ip = (req.ip ?? "unknown").replace(/^::ffff:/, "");
        const user = await this.deps.loginUser.execute({ ...credentials, ip, ipAddress: normalizeIp(req.ip) });
        const session = await this.deps.sessionIssuer.issue(user);
        sendSession(res.status(200), user, session, refreshTransport ?? "body", this.deps.cookieSecure);
    });

    refresh = asyncHandler(async (req: Request, res: Response) => {
        requireJsonForRefresh(req);
        const body = parseBody(refreshSchema, req.body ?? {});
        const source = resolveRefreshToken(req, body.refreshToken, "strict");
        if (!source) throw new UnauthenticatedError("unauthenticated");
        const ip = (req.ip ?? "unknown").replace(/^::ffff:/, "");
        const outcome = await this.deps.refreshSession.execute({
            refreshToken: source.token,
            ip,
            ipAddress: normalizeIp(req.ip),
        });
        if (outcome.kind === "conflict") throw new BusinessConflictError("the refresh token was just used");
        if (outcome.kind === "denied") {
            if (source.transport === "cookie") clearRefreshCookie(res, this.deps.cookieSecure);
            throw new UnauthenticatedError("unauthenticated");
        }
        sendSession(res.status(200), outcome.user, outcome.session, source.transport, this.deps.cookieSecure);
    });

    revoke = asyncHandler(async (req: Request, res: Response) => {
        requireJsonForRefresh(req);
        const body = parseBody(revokeSchema, req.body ?? {});
        const source = resolveRefreshToken(req, body.refreshToken, "lenient");
        if (source) await this.deps.revokeSession.execute({ refreshToken: source.token });
        clearRefreshCookie(res, this.deps.cookieSecure);
        res.status(204).end();
    });
}
