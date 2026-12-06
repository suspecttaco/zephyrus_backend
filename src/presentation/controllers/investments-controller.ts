import type { Request, Response } from "express";
import type { CreateInvestmentForGroup } from "../../application/use-cases/investments/create-investment-for-group.js";
import type { GetInvestment } from "../../application/use-cases/investments/get-investment.js";
import type { ListInvestmentContributions } from "../../application/use-cases/investments/list-investment-contributions.js";
import type { ListInvestmentReturns } from "../../application/use-cases/investments/list-investment-returns.js";
import type { ListInvestments } from "../../application/use-cases/investments/list-investments.js";
import type { RegisterContributionForGroup } from "../../application/use-cases/investments/register-contribution-for-group.js";
import type { RegisterInvestmentReturn } from "../../application/use-cases/investments/register-investment-return.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createInvestmentContributionSchema,
    createInvestmentReturnSchema,
    createInvestmentSchema,
    investmentContributionListQuerySchema,
    investmentListQuerySchema,
    investmentReturnListQuerySchema,
} from "../schemas/investment-schemas.js";
import {
    serializeInvestment,
    serializeInvestmentContribution,
    serializeInvestmentContributionResult,
    serializeInvestmentReturn,
    serializeInvestmentReturnResult,
    serializePage,
} from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface InvestmentsControllerDependencies {
    listInvestments: ListInvestments;
    getInvestment: GetInvestment;
    createInvestment: CreateInvestmentForGroup;
    registerContribution: RegisterContributionForGroup;
    listContributions: ListInvestmentContributions;
    registerReturn: RegisterInvestmentReturn;
    listReturns: ListInvestmentReturns;
}

export class InvestmentsController {
    constructor(private readonly deps: InvestmentsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, estado } = parseSearchQuery(investmentListQuerySchema, req.query);
        const result = await this.deps.listInvestments.execute({
            context,
            groupId: grupo,
            status: estado,
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeInvestment));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const investment = await this.deps.getInvestment.execute({
            context,
            investmentId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeInvestment(investment));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createInvestmentSchema, req.body);
        res.status(201).json(serializeInvestment(await this.deps.createInvestment.execute({ context, ...body })));
    });

    contribute = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createInvestmentContributionSchema, req.body);
        const { contribution, investment } = await this.deps.registerContribution.execute({
            context,
            investmentId: routeParams(idParams, req).id,
            ...body,
        });
        res.status(201).json(serializeInvestmentContributionResult(contribution, investment));
    });

    listContributions = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { userId, ...query } = parseSearchQuery(investmentContributionListQuerySchema, req.query);
        const result = await this.deps.listContributions.execute({
            context,
            investmentId: routeParams(idParams, req).id,
            userId,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeInvestmentContribution));
    });

    registerReturn = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createInvestmentReturnSchema, req.body);
        const { investmentReturn, investment } = await this.deps.registerReturn.execute({
            context,
            investmentId: routeParams(idParams, req).id,
            ...body,
        });
        res.status(201).json(serializeInvestmentReturnResult(investmentReturn, investment));
    });

    listReturns = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(investmentReturnListQuerySchema, req.query);
        const result = await this.deps.listReturns.execute({
            context,
            investmentId: routeParams(idParams, req).id,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeInvestmentReturn));
    });
}
