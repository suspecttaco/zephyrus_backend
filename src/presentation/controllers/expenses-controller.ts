import type { Request, Response } from "express";
import type { CreateExpenseForGroup } from "../../application/use-cases/expenses/create-expense-for-group.js";
import type { DeleteExpense } from "../../application/use-cases/expenses/delete-expense.js";
import type { GetExpense } from "../../application/use-cases/expenses/get-expense.js";
import type { ListExpenses } from "../../application/use-cases/expenses/list-expenses.js";
import type { SplitExpense } from "../../application/use-cases/expenses/split-expense.js";
import type { UpdateExpense } from "../../application/use-cases/expenses/update-expense.js";
import type { ExpenseDebtViews } from "../../application/use-cases/household-debts/expense-debt-views.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createExpenseSchema,
    expenseListQuerySchema,
    splitExpenseSchema,
    updateExpenseSchema,
} from "../schemas/expense-schemas.js";
import { serializeExpense, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface ExpensesControllerDependencies {
    listExpenses: ListExpenses;
    getExpense: GetExpense;
    createExpense: CreateExpenseForGroup;
    splitExpense: SplitExpense;
    updateExpense: UpdateExpense;
    deleteExpense: DeleteExpense;
    expenseDebts: ExpenseDebtViews;
}

export class ExpensesController {
    constructor(private readonly deps: ExpensesControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, categoria, mes, from, to } = parseSearchQuery(
            expenseListQuerySchema,
            req.query,
        );
        const result = await this.deps.listExpenses.execute({
            context,
            groupId: grupo,
            categoryId: categoria,
            month: mes,
            from,
            to,
            query: { page, limit, sortBy, order },
        });
        const debts = await this.deps.expenseDebts.forExpenses(
            context,
            result.items.map((item) => item.expense),
        );
        res.status(200).json(
            serializePage(result, { page, limit }, (item) => serializeExpense(item, debts.get(item.expense.id))),
        );
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const result = await this.deps.getExpense.execute({ context, expenseId: routeParams(idParams, req).id });
        const debts = await this.deps.expenseDebts.forExpenses(context, [result.expense]);
        res.status(200).json(serializeExpense(result, debts.get(result.expense.id)));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createExpenseSchema, req.body);
        res.status(201).json(serializeExpense(await this.deps.createExpense.execute({ context, ...body })));
    });

    split = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(splitExpenseSchema, req.body);
        res.status(201).json(serializeExpense(await this.deps.splitExpense.execute({ context, ...body })));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateExpenseSchema, req.body);
        const result = await this.deps.updateExpense.execute({
            context,
            expenseId: routeParams(idParams, req).id,
            changes,
        });
        const debts = await this.deps.expenseDebts.forExpenses(context, [result.expense]);
        res.status(200).json(serializeExpense(result, debts.get(result.expense.id)));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteExpense.execute({ context, expenseId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
