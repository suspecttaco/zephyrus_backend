import type { Request, Response } from "express";
import type { GetHouseholdLimits } from "../../application/use-cases/limits/get-household-limits.js";
import type { GetUserLimits } from "../../application/use-cases/limits/get-user-limits.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface LimitsControllerDependencies {
    getUserLimits: GetUserLimits;
    getHouseholdLimits: GetHouseholdLimits;
}

export class LimitsController {
    constructor(private readonly deps: LimitsControllerDependencies) {}

    user = asyncHandler(async (req: Request, res: Response) => {
        const limits = await this.deps.getUserLimits.execute({ context: getAuthenticatedContext(req) });
        res.status(200).json(limits);
    });

    household = asyncHandler(async (req: Request, res: Response) => {
        const resources = await this.deps.getHouseholdLimits.execute({
            context: getAuthenticatedContext(req),
            groupId: routeParams(idParams, req).id,
        });
        res.status(200).json({ resources });
    });
}
