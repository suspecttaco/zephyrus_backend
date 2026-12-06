import type { Request, Response } from "express";
import type { CreateAccount } from "../../application/use-cases/create-account.js";
import type { DeleteAccount } from "../../application/use-cases/delete-account.js";
import type { GetAccount } from "../../application/use-cases/get-account.js";
import type { GetAccountSummary } from "../../application/use-cases/get-account-summary.js";
import type { ListCardPayments } from "../../application/use-cases/list-card-payments.js";
import type { RegisterCardPayment } from "../../application/use-cases/register-card-payment.js";
import type { ListCardCutoffs } from "../../application/use-cases/list-card-cutoffs.js";
import type { ListAccounts } from "../../application/use-cases/list-accounts.js";
import type { AccountChanges, UpdateAccount } from "../../application/use-cases/update-account.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { cardCutoffQuerySchema } from "../schemas/card-cutoff-schemas.js";
import { cardPaymentListQuerySchema, createCardPaymentSchema } from "../schemas/card-payment-schemas.js";
import { createAccountSchema, updateAccountSchema } from "../schemas/account-schemas.js";
import {
    serializeAccount,
    serializeAccountSummary,
    serializeCardCutoff,
    serializeCardPayment,
    serializeCardPaymentResult,
    serializePage,
} from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface AccountsControllerDependencies {
    listAccounts: ListAccounts;
    getAccount: GetAccount;
    getAccountSummary: GetAccountSummary;
    listCardCutoffs: ListCardCutoffs;
    registerCardPayment: RegisterCardPayment;
    listCardPayments: ListCardPayments;
    createAccount: CreateAccount;
    updateAccount: UpdateAccount;
    deleteAccount: DeleteAccount;
    unitOfWork: UnitOfWork;
}

export class AccountsController {
    constructor(private readonly deps: AccountsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const accounts = await this.deps.listAccounts.execute(getAuthenticatedContext(req));
        res.status(200).json(accounts.map(serializeAccount));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const account = await this.deps.getAccount.execute({
            accountId: routeParams(idParams, req).id,
            context: getAuthenticatedContext(req),
        });
        res.status(200).json(serializeAccount(account));
    });

    cutoffs = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(cardCutoffQuerySchema, req.query);
        const rows = await this.deps.listCardCutoffs.execute({ context, withinDays: query.dias });
        res.status(200).json(rows.map(serializeCardCutoff));
    });

    summary = asyncHandler(async (req: Request, res: Response) => {
        const summary = await this.deps.getAccountSummary.execute({
            accountId: routeParams(idParams, req).id,
            context: getAuthenticatedContext(req),
        });
        res.status(200).json(serializeAccountSummary(summary));
    });

    registerPayment = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createCardPaymentSchema, req.body);
        const result = await this.deps.registerCardPayment.execute({
            cardAccountId: routeParams(idParams, req).id,
            sourceAccountId: body.sourceAccountId,
            amountInCents: body.amountInCents,
            description: body.description,
            date: body.date,
            context,
        });
        res.status(201).json(serializeCardPaymentResult(result));
    });

    listPayments = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, from, to } = parseSearchQuery(cardPaymentListQuerySchema, req.query);
        const result = await this.deps.listCardPayments.execute({
            accountId: routeParams(idParams, req).id,
            context: getAuthenticatedContext(req),
            query: { page, limit, sortBy, order, from, to },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeCardPayment));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createAccountSchema, req.body);
        const account = await this.deps.unitOfWork.run(() =>
            this.deps.createAccount.execute({
                userId: context.ownerUserId,
                name: body.name,
                type: body.type,
                creditLimitInCents: body.creditLimitInCents ?? undefined,
                cutOffDay: body.cutOffDay ?? undefined,
                paymentDueDays: body.paymentDueDays ?? undefined,
                cutOffDayPurchaseCycle: body.cutOffDayPurchaseCycle,
                context,
            }),
        );
        res.status(201).json(serializeAccount(account));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(updateAccountSchema, req.body);
        const changes: AccountChanges = { name: body.name };
        if (body.creditLimitInCents !== undefined) changes.creditLimitInCents = body.creditLimitInCents;
        if (body.cutOffDay !== undefined) changes.cutOffDay = body.cutOffDay;
        if (body.paymentDueDays !== undefined) changes.paymentDueDays = body.paymentDueDays;
        if (body.cutOffDayPurchaseCycle !== undefined) changes.cutOffDayPurchaseCycle = body.cutOffDayPurchaseCycle;
        const account = await this.deps.unitOfWork.run(() =>
            this.deps.updateAccount.execute({
                accountId: routeParams(idParams, req).id,
                context,
                changes,
                requestedType: body.type,
            }),
        );
        res.status(200).json(serializeAccount(account));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.unitOfWork.run(() =>
            this.deps.deleteAccount.execute({ accountId: routeParams(idParams, req).id, context }),
        );
        res.status(204).end();
    });
}
