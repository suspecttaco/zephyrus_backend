import type { Request, Response } from "express";
import type { GetCurrentUser } from "../../application/use-cases/get-current-user.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { serializeUser } from "../serializers.js";

export interface ProfileControllerDependencies {
    getCurrentUser: GetCurrentUser;
}

export class ProfileController {
    constructor(private readonly deps: ProfileControllerDependencies) {}

    me = asyncHandler(async (req: Request, res: Response) => {
        const user = await this.deps.getCurrentUser.execute(getAuthenticatedContext(req));
        res.status(200).json(serializeUser(user));
    });
}
