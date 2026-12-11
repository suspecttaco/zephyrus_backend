import type { Request, Response } from "express";
import type { Logout } from "../../application/use-cases/logout.js";
import type { RevokeSession } from "../../application/use-cases/auth/revoke-session.js";
import { getAuthenticatedContext, getAuthenticatedSession } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { clearRefreshCookie, readRefreshCookie } from "../refresh-cookie.js";
import { requireJsonForRefresh, resolveRefreshToken } from "../refresh-token-source.js";
import { parseBody } from "../request-validation.js";
import { logoutSchema } from "../schemas/auth-schemas.js";

export interface SessionControllerDependencies {
    logout: Logout;
    revokeSession: RevokeSession;
    cookieSecure: boolean;
    onLogout?: (tokenId: string) => void;
}

export class SessionController {
    constructor(private readonly deps: SessionControllerDependencies) {}

    logout = asyncHandler(async (req: Request, res: Response) => {
        requireJsonForRefresh(req);
        const body = parseBody(logoutSchema, req.body ?? {});
        const source = resolveRefreshToken(req, body.refreshToken, "lenient");
        const session = getAuthenticatedSession(req);
        await this.deps.logout.execute(session);
        this.deps.onLogout?.(session.tokenId);
        if (source) {
            await this.deps.revokeSession.execute({
                refreshToken: source.token,
                ownerUserId: getAuthenticatedContext(req).ownerUserId,
            });
        }
        // Sin cookie ni token la respuesta es la de siempre: no se emite una cabecera Set-Cookie sin motivo.
        if (source || readRefreshCookie(req).kind !== "absent") clearRefreshCookie(res, this.deps.cookieSecure);
        res.status(204).end();
    });
}
