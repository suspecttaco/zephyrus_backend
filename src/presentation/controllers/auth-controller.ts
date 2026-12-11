import type { Request, Response } from "express";
import type { AuditedLogin } from "../../application/audited-login.js";
import type { AuditedRefresh } from "../../application/audited-refresh.js";
import type { AuditedRegisterUser } from "../../application/audited-register-user.js";
import type { SessionIssuer } from "../../application/session-issuer.js";
import type { RevokeSession } from "../../application/use-cases/auth/revoke-session.js";
import { BusinessConflictError, UnauthenticatedError } from "../../domain/errors.js";
import { normalizeIp } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { clearRefreshCookie, setRefreshCookie } from "../refresh-cookie.js";
import { requireJsonForRefresh, resolveRefreshToken } from "../refresh-token-source.js";
import { parseBody } from "../request-validation.js";
import { loginRequestSchema, refreshSchema, registerRequestSchema, revokeSchema } from "../schemas/auth-schemas.js";
import type { RefreshTransport } from "../schemas/auth-schemas.js";
import { serializeAuthSession } from "../serializers.js";

export interface AuthControllerDependencies {
    registerUser: AuditedRegisterUser;
    loginUser: AuditedLogin;
    sessionIssuer: SessionIssuer;
    refreshSession: AuditedRefresh;
    revokeSession: RevokeSession;
    cookieSecure: boolean;
}

export class AuthController {
    constructor(private readonly deps: AuthControllerDependencies) {}

    register = asyncHandler(async (req: Request, res: Response) => {
        const { refreshTransport, ...credentials } = parseBody(registerRequestSchema, req.body);
        const user = await this.deps.registerUser.execute({ ...credentials, ipAddress: normalizeIp(req.ip) });
        const session = await this.deps.sessionIssuer.issue(user);
        this.respondWithSession(res.status(201), user, session, refreshTransport ?? "body");
    });

    login = asyncHandler(async (req: Request, res: Response) => {
        const { refreshTransport, ...credentials } = parseBody(loginRequestSchema, req.body);
        const ip = (req.ip ?? "unknown").replace(/^::ffff:/, "");
        const user = await this.deps.loginUser.execute({ ...credentials, ip, ipAddress: normalizeIp(req.ip) });
        const session = await this.deps.sessionIssuer.issue(user);
        this.respondWithSession(res.status(200), user, session, refreshTransport ?? "body");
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
        this.respondWithSession(res.status(200), outcome.user, outcome.session, source.transport);
    });

    revoke = asyncHandler(async (req: Request, res: Response) => {
        requireJsonForRefresh(req);
        const body = parseBody(revokeSchema, req.body ?? {});
        const source = resolveRefreshToken(req, body.refreshToken, "lenient");
        if (source) await this.deps.revokeSession.execute({ refreshToken: source.token });
        clearRefreshCookie(res, this.deps.cookieSecure);
        res.status(204).end();
    });

    private respondWithSession(
        res: Response,
        user: Parameters<typeof serializeAuthSession>[0],
        session: Parameters<typeof serializeAuthSession>[1],
        transport: RefreshTransport,
    ): void {
        if (transport === "cookie") {
            setRefreshCookie(res, session.refreshToken, session.refreshExpiresIn, this.deps.cookieSecure);
        }
        res.json(serializeAuthSession(user, session, transport));
    }
}
