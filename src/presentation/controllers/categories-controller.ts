import type { Request, Response } from "express";
import type { GetCategory } from "../../application/use-cases/categories/get-category.js";
import type { ListCategories } from "../../application/use-cases/categories/list-categories.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { categoryListQuerySchema } from "../schemas/category-schemas.js";
import { serializeCategory, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface CategoriesControllerDependencies {
    listCategories: ListCategories;
    getCategory: GetCategory;
}

export class CategoriesController {
    constructor(private readonly deps: CategoriesControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(categoryListQuerySchema, req.query);
        const page = await this.deps.listCategories.execute({ context, query });
        res.status(200).json(serializePage(page, query, serializeCategory));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const category = await this.deps.getCategory.execute({ context, categoryId: routeParams(idParams, req).id });
        res.status(200).json(serializeCategory(category));
    });
}
