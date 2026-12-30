import type { Request, Response } from "express";
import type {
    CreateExpenseForGroup,
    ExpenseWithParticipations,
} from "../../application/use-cases/expenses/create-expense-for-group.js";
import type { CategoryResolver } from "../../application/category-resolver.js";
import type { DeleteExpense } from "../../application/use-cases/expenses/delete-expense.js";
import type { GetExpense } from "../../application/use-cases/expenses/get-expense.js";
import type { ListExpenses } from "../../application/use-cases/expenses/list-expenses.js";
import type { SplitExpense } from "../../application/use-cases/expenses/split-expense.js";
import type { UpdateExpense } from "../../application/use-cases/expenses/update-expense.js";
import type { ExpenseDebtViews } from "../../application/use-cases/household-debts/expense-debt-views.js";
import type { Expense } from "../../domain/entities/expense.js";
import type { AuthenticatedContext } from "../../application/request-context.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { idempotencyKeyOf } from "../idempotency-key.js";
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
    categories: CategoryResolver;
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
        const expenses = result.items.map((item) => item.expense);
        const names = await this.categoryNames(expenses);
        const debts = await this.deps.expenseDebts.forExpenses(context, expenses);
        res.status(200).json({
            ...serializePage(result, { page, limit }, (item) =>
                serializeExpense(item, names, debts.get(item.expense.id)),
            ),
            totalInCents: result.totalInCents,
        });
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const result = await this.deps.getExpense.execute({ context, expenseId: routeParams(idParams, req).id });
        res.status(200).json(await this.view(context, result));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createExpenseSchema, req.body);
        const result = await this.deps.createExpense.execute({ context, ...body });
        res.status(201).json(await this.view(context, result));
    });

    split = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(splitExpenseSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.splitExpense.execute({ context, ...body, idempotencyKey });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        res.status(result.replayed ? 200 : 201).json(await this.view(context, result));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateExpenseSchema, req.body);
        const result = await this.deps.updateExpense.execute({
            context,
            expenseId: routeParams(idParams, req).id,
            changes,
        });
        res.status(200).json(await this.view(context, result));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteExpense.execute({ context, expenseId: routeParams(idParams, req).id });
        res.status(204).end();
    });

    // Una lectura por hogar: el número de consultas no depende de cuántas categorías aparezcan.
    private async categoryNames(expenses: readonly Expense[]): Promise<Map<string, string>> {
        const names = new Map<string, string>();
        for (const groupId of new Set(expenses.map((expense) => expense.groupId))) {
            const ids = expenses.filter((expense) => expense.groupId === groupId).map((expense) => expense.categoryId);
            for (const [id, name] of await this.deps.categories.namesFor({ groupId }, ids)) names.set(id, name);
        }
        return names;
    }

    private async view(context: AuthenticatedContext, result: ExpenseWithParticipations) {
        const names = await this.categoryNames([result.expense]);
        const debts = await this.deps.expenseDebts.forExpenses(context, [result.expense]);
        return serializeExpense(result, names, debts.get(result.expense.id));
    }
}
