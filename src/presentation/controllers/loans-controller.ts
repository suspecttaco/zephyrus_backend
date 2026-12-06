import type { Request, Response } from "express";
import type { GetLoan } from "../../application/use-cases/loans/get-loan.js";
import type { LiquidateLoanForGroup } from "../../application/use-cases/loans/liquidate-loan-for-group.js";
import type { ListLoanPayments } from "../../application/use-cases/loans/list-loan-payments.js";
import type { ListLoans } from "../../application/use-cases/loans/list-loans.js";
import type { RegisterLoanForGroup } from "../../application/use-cases/loans/register-loan-for-group.js";
import type { RegisterLoanPaymentForGroup } from "../../application/use-cases/loans/register-loan-payment-for-group.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createLoanPaymentSchema,
    createLoanSchema,
    liquidateLoanSchema,
    loanListQuerySchema,
    loanPaymentListQuerySchema,
} from "../schemas/loan-schemas.js";
import { serializeLoan, serializeLoanPayment, serializeLoanPaymentResult, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface LoansControllerDependencies {
    listLoans: ListLoans;
    getLoan: GetLoan;
    registerLoan: RegisterLoanForGroup;
    liquidateLoan: LiquidateLoanForGroup;
    registerLoanPayment: RegisterLoanPaymentForGroup;
    listLoanPayments: ListLoanPayments;
}

export class LoansController {
    constructor(private readonly deps: LoansControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, estado, ...filters } = parseSearchQuery(
            loanListQuerySchema,
            req.query,
        );
        const result = await this.deps.listLoans.execute({
            context,
            groupId: grupo,
            status: estado,
            ...filters,
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeLoan));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const loan = await this.deps.getLoan.execute({ context, loanId: routeParams(idParams, req).id });
        res.status(200).json(serializeLoan(loan));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createLoanSchema, req.body);
        res.status(201).json(serializeLoan(await this.deps.registerLoan.execute({ context, ...body })));
    });

    liquidate = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        // Sin cuerpo (req.body undefined) equivale a {}; cualquier campo se rechaza.
        parseBody(liquidateLoanSchema, req.body ?? {});
        const loan = await this.deps.liquidateLoan.execute({ context, loanId: routeParams(idParams, req).id });
        res.status(200).json(serializeLoan(loan));
    });

    registerPayment = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createLoanPaymentSchema, req.body);
        const { payment, loan } = await this.deps.registerLoanPayment.execute({
            context,
            loanId: routeParams(idParams, req).id,
            ...body,
        });
        res.status(201).json(serializeLoanPaymentResult(payment, loan));
    });

    listPayments = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(loanPaymentListQuerySchema, req.query);
        const result = await this.deps.listLoanPayments.execute({
            context,
            loanId: routeParams(idParams, req).id,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeLoanPayment));
    });
}
