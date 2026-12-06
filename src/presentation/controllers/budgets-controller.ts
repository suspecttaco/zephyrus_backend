import type { Request, Response } from "express";
import type { CreateBudget } from "../../application/use-cases/budgets/create-budget.js";
import type { ListBudgets } from "../../application/use-cases/budgets/list-budgets.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { budgetListQuerySchema, createBudgetSchema } from "../schemas/budget-schemas.js";
import { serializeBudget, serializePage } from "../serializers.js";

export interface BudgetsControllerDependencies {
    listBudgets: ListBudgets;
    createBudget: CreateBudget;
}

export class BudgetsController {
    constructor(private readonly deps: BudgetsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, categoria, mes } = parseSearchQuery(
            budgetListQuerySchema,
            req.query,
        );
        const result = await this.deps.listBudgets.execute({
            context,
            groupId: grupo,
            categoryId: categoria,
            month: mes,
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeBudget));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createBudgetSchema, req.body);
        res.status(201).json(serializeBudget(await this.deps.createBudget.execute({ context, ...body })));
    });
}
