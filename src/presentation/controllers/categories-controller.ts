import type { Request, Response } from "express";
import type { CreateCategory } from "../../application/use-cases/categories/create-category.js";
import type { DeleteCategory } from "../../application/use-cases/categories/delete-category.js";
import type { GetCategory } from "../../application/use-cases/categories/get-category.js";
import type { ListCategories } from "../../application/use-cases/categories/list-categories.js";
import type { RenameCategory } from "../../application/use-cases/categories/rename-category.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { categoryBodySchema, categoryListQuerySchema } from "../schemas/category-schemas.js";
import { serializeCategory, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface CategoriesControllerDependencies {
    listCategories: ListCategories;
    getCategory: GetCategory;
    createCategory: CreateCategory;
    renameCategory: RenameCategory;
    deleteCategory: DeleteCategory;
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

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { name } = parseBody(categoryBodySchema, req.body);
        res.status(201).json(serializeCategory(await this.deps.createCategory.execute({ context, name })));
    });

    rename = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { name } = parseBody(categoryBodySchema, req.body);
        const category = await this.deps.renameCategory.execute({
            context,
            categoryId: routeParams(idParams, req).id,
            name,
        });
        res.status(200).json(serializeCategory(category));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteCategory.execute({ context, categoryId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
