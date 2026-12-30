import type { Request, Response } from "express";
import type { ArchiveScopedCategory } from "../../application/use-cases/categories/archive-scoped-category.js";
import type { CreateScopedCategory } from "../../application/use-cases/categories/create-scoped-category.js";
import type { ListScopedCategories } from "../../application/use-cases/categories/list-scoped-categories.js";
import type { RenameScopedCategory } from "../../application/use-cases/categories/rename-scoped-category.js";
import type { RestoreScopedCategory } from "../../application/use-cases/categories/restore-scoped-category.js";
import type { AuthenticatedContext } from "../../application/request-context.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { scopedCategoryBodySchema } from "../schemas/category-schemas.js";
import { categoryParams, idParams, scopedCategoryParams } from "../schemas/param-schemas.js";

export interface ScopedCategoriesControllerDependencies {
    list: ListScopedCategories;
    create: CreateScopedCategory;
    rename: RenameScopedCategory;
    archive: ArchiveScopedCategory;
    restore: RestoreScopedCategory;
}

// Qué lista toca la petición: la del hogar de la ruta o la del propio solicitante.
export interface CategoryTarget {
    targetId(req: Request, context: AuthenticatedContext): string;
    item(req: Request, context: AuthenticatedContext): { targetId: string; categoryId: string };
}

export const householdCategoryTarget: CategoryTarget = {
    targetId: (req) => routeParams(idParams, req).id,
    item: (req) => {
        const { id, categoryId } = routeParams(scopedCategoryParams, req);
        return { targetId: id, categoryId };
    },
};

export const personalCategoryTarget: CategoryTarget = {
    targetId: (_req, context) => context.ownerUserId,
    item: (req, context) => ({
        targetId: context.ownerUserId,
        categoryId: routeParams(categoryParams, req).categoryId,
    }),
};

export class ScopedCategoriesController {
    constructor(
        private readonly deps: ScopedCategoriesControllerDependencies,
        private readonly target: CategoryTarget,
    ) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const targetId = this.target.targetId(req, context);
        res.status(200).json(await this.deps.list.execute({ context, targetId }));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const targetId = this.target.targetId(req, context);
        const { name } = parseBody(scopedCategoryBodySchema, req.body);
        res.status(201).json(await this.deps.create.execute({ context, targetId, name }));
    });

    rename = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { targetId, categoryId } = this.target.item(req, context);
        const { name } = parseBody(scopedCategoryBodySchema, req.body);
        res.status(200).json(await this.deps.rename.execute({ context, targetId, categoryId, name }));
    });

    archive = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.archive.execute({ context, ...this.target.item(req, context) });
        res.status(204).end();
    });

    restore = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        res.status(200).json(await this.deps.restore.execute({ context, ...this.target.item(req, context) }));
    });
}
