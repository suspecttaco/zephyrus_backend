import type { Request, Response } from "express";
import type { Logout } from "../../application/use-cases/logout.js";
import { getAuthenticatedSession } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { logoutSchema } from "../schemas/auth-schemas.js";

export interface SessionControllerDependencies {
    logout: Logout;
    onLogout?: (tokenId: string) => void;
}

export class SessionController {
    constructor(private readonly deps: SessionControllerDependencies) {}

    logout = asyncHandler(async (req: Request, res: Response) => {
        parseBody(logoutSchema, req.body ?? {});
        const session = getAuthenticatedSession(req);
        await this.deps.logout.execute(session);
        this.deps.onLogout?.(session.tokenId);
        res.status(204).end();
    });
}
