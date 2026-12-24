import type { Response } from "express";
import type { IssuedSession } from "../application/session-issuer.js";
import type { User } from "../domain/entities/user.js";
import { setRefreshCookie } from "./refresh-cookie.js";
import type { RefreshTransport } from "./schemas/auth-schemas.js";
import { serializeAuthSession } from "./serializers.js";

export function sendSession(
    res: Response,
    user: User,
    session: IssuedSession,
    transport: RefreshTransport,
    cookieSecure: boolean,
): void {
    if (transport === "cookie") {
        setRefreshCookie(res, session.refreshToken, session.refreshExpiresIn, cookieSecure);
    }
    res.json(serializeAuthSession(user, session, transport));
}
