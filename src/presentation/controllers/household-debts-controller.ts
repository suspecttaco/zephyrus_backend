import type { Request, Response } from "express";
import type {
    GetHouseholdDebt,
    GetHouseholdDebtSummary,
    ListHouseholdDebtCollections,
    ListHouseholdDebts,
} from "../../application/use-cases/household-debts/household-debt-queries.js";
import type {
    CancelHouseholdDebt,
    DisputeHouseholdDebt,
    ResolveHouseholdDebtDispute,
    SetHouseholdDebtDueDate,
    WithdrawHouseholdDebtDispute,
} from "../../application/use-cases/household-debts/household-debt-transitions.js";
import type { CreateHouseholdDebt } from "../../application/use-cases/household-debts/create-household-debt.js";
import type { RegisterHouseholdDebtCollection } from "../../application/use-cases/household-debts/register-household-debt-collection.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { idempotencyKeyOf } from "../idempotency-key.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import {
    collectHouseholdDebtSchema,
    createHouseholdDebtSchema,
    disputeHouseholdDebtSchema,
    emptyHouseholdDebtActionSchema,
    householdDebtCollectionListQuerySchema,
    householdDebtDueDateSchema,
    householdDebtListQuerySchema,
    householdDebtSummaryQuerySchema,
    resolveHouseholdDebtDisputeSchema,
} from "../schemas/household-debt-schemas.js";
import { idParams } from "../schemas/param-schemas.js";
import { serializeHouseholdDebt, serializeHouseholdDebtCollection, serializePage } from "../serializers.js";

export interface HouseholdDebtsControllerDependencies {
    createHouseholdDebt: CreateHouseholdDebt;
    registerCollection: RegisterHouseholdDebtCollection;
    disputeDebt: DisputeHouseholdDebt;
    withdrawDispute: WithdrawHouseholdDebtDispute;
    resolveDispute: ResolveHouseholdDebtDispute;
    cancelDebt: CancelHouseholdDebt;
    setDebtDueDate: SetHouseholdDebtDueDate;
    getDebt: GetHouseholdDebt;
    listDebts: ListHouseholdDebts;
    listCollections: ListHouseholdDebtCollections;
    getSummary: GetHouseholdDebtSummary;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class HouseholdDebtsController {
    constructor(private readonly deps: HouseholdDebtsControllerDependencies) {}

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createHouseholdDebtSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.createHouseholdDebt.execute({ context, ...body, idempotencyKey });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        res.status(result.replayed ? 200 : 201).json(serializeHouseholdDebt(result));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, grupo, estado, rol, deudorId, acreedorId, gastoId, desde, hasta } =
            parseSearchQuery(householdDebtListQuerySchema, req.query);
        const result = await this.deps.listDebts.execute({
            context: getAuthenticatedContext(req),
            groupId: grupo,
            status: estado,
            role: rol === undefined ? undefined : rol === "acreedor" ? "creditor" : "debtor",
            debtorId: deudorId,
            creditorId: acreedorId,
            expenseId: gastoId,
            from: desde,
            to: hasta === undefined ? undefined : new Date(hasta.getTime() + DAY_MS),
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeHouseholdDebt));
    });

    summary = asyncHandler(async (req: Request, res: Response) => {
        const { grupo } = parseSearchQuery(householdDebtSummaryQuerySchema, req.query);
        res.status(200).json(
            await this.deps.getSummary.execute({ context: getAuthenticatedContext(req), groupId: grupo }),
        );
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const view = await this.deps.getDebt.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeHouseholdDebt(view));
    });

    listCollections = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit } = parseSearchQuery(householdDebtCollectionListQuerySchema, req.query);
        const result = await this.deps.listCollections.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
            page,
            limit,
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeHouseholdDebtCollection));
    });

    collect = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(collectHouseholdDebtSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.registerCollection.execute({
            context,
            debtId: routeParams(idParams, req).id,
            amountInCents: body.amountInCents,
            idempotencyKey,
        });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        res.status(result.replayed ? 200 : 201).json({
            collection: serializeHouseholdDebtCollection(result.collection),
            debt: serializeHouseholdDebt({ debt: result.debt, role: result.role }),
        });
    });

    dispute = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(disputeHouseholdDebtSchema, req.body);
        const result = await this.deps.disputeDebt.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
            reason: body.reason,
        });
        res.status(200).json(serializeHouseholdDebt(result));
    });

    withdrawDispute = asyncHandler(async (req: Request, res: Response) => {
        parseBody(emptyHouseholdDebtActionSchema, req.body ?? {});
        const result = await this.deps.withdrawDispute.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeHouseholdDebt(result));
    });

    resolveDispute = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(resolveHouseholdDebtDisputeSchema, req.body);
        const result = await this.deps.resolveDispute.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
            action: body.action,
        });
        res.status(200).json(serializeHouseholdDebt(result));
    });

    setDueDate = asyncHandler(async (req: Request, res: Response) => {
        const body = parseBody(householdDebtDueDateSchema, req.body);
        const result = await this.deps.setDebtDueDate.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
            dueDate: body.dueDate,
        });
        res.status(200).json(serializeHouseholdDebt(result));
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        parseBody(emptyHouseholdDebtActionSchema, req.body ?? {});
        const result = await this.deps.cancelDebt.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeHouseholdDebt(result));
    });
}
