import type { Request, Response } from "express";
import type { CategoryResolver } from "../../application/category-resolver.js";
import type { GetHouseholdSummary } from "../../application/use-cases/projections/get-household-summary.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { householdSummaryQuerySchema } from "../schemas/household-summary-schemas.js";
import { serializeHouseholdSummary } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface HouseholdSummaryControllerDependencies {
    getHouseholdSummary: GetHouseholdSummary;
    categories: CategoryResolver;
}

export class HouseholdSummaryController {
    constructor(private readonly deps: HouseholdSummaryControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const filter = parseSearchQuery(householdSummaryQuerySchema, req.query);
        const result = await this.deps.getHouseholdSummary.execute({
            context,
            groupId: routeParams(idParams, req).id,
            filter: { from: filter.from, to: filter.to },
        });
        const names = await this.deps.categories.namesFor(
            { groupId: result.groupId },
            result.summary.expenses.byCategory.map((bucket) => bucket.categoryId),
        );
        res.status(200).json({ data: serializeHouseholdSummary(result, names) });
    });
}
