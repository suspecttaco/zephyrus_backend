import type { Request, Response } from "express";
import type { CancelPersonalDebt } from "../../application/use-cases/personal-debts/cancel-personal-debt.js";
import type { CollectContactDebts } from "../../application/use-cases/personal-debts/collect-contact-debts.js";
import type { GetContactReceivable } from "../../application/use-cases/personal-debts/contact-receivable.js";
import type { CreatePersonalDebt } from "../../application/use-cases/personal-debts/create-personal-debt.js";
import type {
    GetDebtSummary,
    GetPersonalDebt,
    ListDebtCollections,
    ListPersonalDebts,
} from "../../application/use-cases/personal-debts/queries.js";
import type { SetPersonalDebtDueDate } from "../../application/use-cases/personal-debts/set-personal-debt-due-date.js";
import type { PersonalDebtViewBuilder } from "../../application/use-cases/personal-debts/personal-debt-views.js";
import type { RegisterDebtCollection } from "../../application/use-cases/personal-debts/register-debt-collection.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { idempotencyKeyOf } from "../idempotency-key.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import {
    cancelDebtSchema,
    collectContactDebtsSchema,
    collectionListQuerySchema,
    createPersonalDebtSchema,
    personalDebtListQuerySchema,
    personalDebtDueDateSchema,
    registerCollectionSchema,
} from "../schemas/personal-debt-schemas.js";
import {
    serializeContactReceivable,
    serializeDebtCollection,
    serializePage,
    serializePersonalDebt,
} from "../serializers.js";

export interface PersonalDebtsControllerDependencies {
    createPersonalDebt: CreatePersonalDebt;
    registerDebtCollection: RegisterDebtCollection;
    cancelPersonalDebt: CancelPersonalDebt;
    setDebtDueDate: SetPersonalDebtDueDate;
    getPersonalDebt: GetPersonalDebt;
    listPersonalDebts: ListPersonalDebts;
    listDebtCollections: ListDebtCollections;
    getDebtSummary: GetDebtSummary;
    views: PersonalDebtViewBuilder;
    getContactReceivable: GetContactReceivable;
    collectContactDebts: CollectContactDebts;
}

export class PersonalDebtsController {
    constructor(private readonly deps: PersonalDebtsControllerDependencies) {}

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createPersonalDebtSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.createPersonalDebt.execute({
            context,
            contactId: body.contactId,
            concept: body.concept,
            amountInCents: body.amountInCents,
            source: body.source,
            dueDate: body.dueDate,
            idempotencyKey,
        });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        const view = await this.deps.views.buildOne(result.debt);
        res.status(result.replayed ? 200 : 201).json(serializePersonalDebt(view));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, estado, contactId, cuentaId, desde, hasta } = parseSearchQuery(
            personalDebtListQuerySchema,
            req.query,
        );
        const to = hasta === undefined ? undefined : new Date(hasta.getTime() + 24 * 60 * 60 * 1000);
        const result = await this.deps.listPersonalDebts.execute({
            context: getAuthenticatedContext(req),
            query: { page, limit, sortBy, order, status: estado, contactId, accountId: cuentaId, from: desde, to },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializePersonalDebt));
    });

    summary = asyncHandler(async (req: Request, res: Response) => {
        res.status(200).json(await this.deps.getDebtSummary.execute({ context: getAuthenticatedContext(req) }));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const view = await this.deps.getPersonalDebt.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializePersonalDebt(view));
    });

    listCollections = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit } = parseSearchQuery(collectionListQuerySchema, req.query);
        const result = await this.deps.listDebtCollections.execute({
            context: getAuthenticatedContext(req),
            debtId: routeParams(idParams, req).id,
            page,
            limit,
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeDebtCollection));
    });

    collect = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(registerCollectionSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.registerDebtCollection.execute({
            context,
            debtId: routeParams(idParams, req).id,
            amountInCents: body.amountInCents,
            accountId: body.accountId,
            note: body.note,
            idempotencyKey,
        });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        const view = await this.deps.views.buildOne(result.debt);
        res.status(result.replayed ? 200 : 201).json({
            collection: serializeDebtCollection({ collection: result.collection, movementId: result.movementId }),
            debt: serializePersonalDebt(view),
        });
    });

    receivable = asyncHandler(async (req: Request, res: Response) => {
        const receivable = await this.deps.getContactReceivable.execute({
            context: getAuthenticatedContext(req),
            contactId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeContactReceivable(receivable));
    });

    collectContact = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(collectContactDebtsSchema, req.body);
        const idempotencyKey = idempotencyKeyOf(req);
        const result = await this.deps.collectContactDebts.execute({
            context,
            contactId: routeParams(idParams, req).id,
            accountId: body.accountId,
            amountInCents: body.amountInCents,
            snapshot: body.snapshot,
            creditorAccountId: body.creditorAccountId,
            note: body.note,
            idempotencyKey,
        });
        if (result.replayed) res.setHeader("Idempotent-Replayed", "true");
        const views = await this.deps.views.build(result.debts);
        res.status(result.replayed ? 200 : 201).json({
            accountId: result.accountId,
            amountInCents: result.amountInCents,
            collections: result.collections.map(serializeDebtCollection),
            debts: views.map(serializePersonalDebt),
        });
    });

    setDueDate = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(personalDebtDueDateSchema, req.body);
        const debt = await this.deps.setDebtDueDate.execute({
            context,
            debtId: routeParams(idParams, req).id,
            dueDate: body.dueDate,
        });
        res.status(200).json(serializePersonalDebt(await this.deps.views.buildOne(debt)));
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(cancelDebtSchema, req.body ?? {});
        const debt = await this.deps.cancelPersonalDebt.execute({ context, debtId: routeParams(idParams, req).id });
        res.status(200).json(serializePersonalDebt(await this.deps.views.buildOne(debt)));
    });
}
