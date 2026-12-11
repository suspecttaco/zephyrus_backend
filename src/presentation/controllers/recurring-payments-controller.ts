import type { Request, Response } from "express";
import type { ConfirmRecurringPayment } from "../../application/use-cases/recurring-payments/confirm-recurring-payment.js";
import type { CreateRecurringPayment } from "../../application/use-cases/recurring-payments/create-recurring-payment.js";
import type { DeleteRecurringPayment } from "../../application/use-cases/recurring-payments/delete-recurring-payment.js";
import type { GetRecurringPayment } from "../../application/use-cases/recurring-payments/get-recurring-payment.js";
import type { ListRecurringPaymentOccurrences } from "../../application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import type { ListRecurringPayments } from "../../application/use-cases/recurring-payments/list-recurring-payments.js";
import type { UpdateRecurringPayment } from "../../application/use-cases/recurring-payments/update-recurring-payment.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import {
    confirmRecurringPaymentSchema,
    occurrencesQuerySchema,
    recurringPaymentListQuerySchema,
    recurringPaymentSchema,
} from "../schemas/recurring-payment-schemas.js";
import {
    serializeOccurrence,
    serializePage,
    serializeRecurringConfirmation,
    serializeRecurringPayment,
} from "../serializers.js";

export interface RecurringPaymentsControllerDependencies {
    listRecurringPayments: ListRecurringPayments;
    getRecurringPayment: GetRecurringPayment;
    createRecurringPayment: CreateRecurringPayment;
    updateRecurringPayment: UpdateRecurringPayment;
    deleteRecurringPayment: DeleteRecurringPayment;
    listOccurrences: ListRecurringPaymentOccurrences;
    confirmRecurringPayment: ConfirmRecurringPayment;
}

export class RecurringPaymentsController {
    constructor(private readonly deps: RecurringPaymentsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, sortBy, order, accountId, frequency, category } = parseSearchQuery(
            recurringPaymentListQuerySchema,
            req.query,
        );
        const result = await this.deps.listRecurringPayments.execute({
            context: getAuthenticatedContext(req),
            query: { page, limit, sortBy, order, accountId, frequency, category },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeRecurringPayment));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const view = await this.deps.getRecurringPayment.execute({
            context: getAuthenticatedContext(req),
            paymentId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeRecurringPayment(view));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const view = await this.deps.createRecurringPayment.execute({
            context,
            payment: parseBody(recurringPaymentSchema, req.body),
        });
        res.status(201).json(serializeRecurringPayment(view));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const view = await this.deps.updateRecurringPayment.execute({
            context,
            paymentId: routeParams(idParams, req).id,
            payment: parseBody(recurringPaymentSchema, req.body),
        });
        res.status(200).json(serializeRecurringPayment(view));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        await this.deps.deleteRecurringPayment.execute({
            context: getAuthenticatedContext(req),
            paymentId: routeParams(idParams, req).id,
        });
        res.status(204).end();
    });

    occurrences = asyncHandler(async (req: Request, res: Response) => {
        const { page, limit, from, to, accountId, paymentId } = parseSearchQuery(occurrencesQuerySchema, req.query);
        const result = await this.deps.listOccurrences.execute({
            context: getAuthenticatedContext(req),
            from,
            to,
            accountId,
            paymentId,
            page,
            limit,
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeOccurrence));
    });

    confirm = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(confirmRecurringPaymentSchema, req.body);
        const confirmation = await this.deps.confirmRecurringPayment.execute({
            context,
            paymentId: routeParams(idParams, req).id,
            occurrenceDate: body.occurrenceDate,
            paidAt: body.paidAt,
            postedDate: body.postedDate,
            amountInCents: body.amountInCents,
            description: body.description,
        });
        res.status(201).json(serializeRecurringConfirmation(confirmation));
    });
}
