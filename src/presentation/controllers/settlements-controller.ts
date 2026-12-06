import type { Request, RequestHandler, Response } from "express";
import type { SettlementStatus } from "../../domain/enums.js";
import type { CreateSettlement } from "../../application/use-cases/settlements/create-settlement.js";
import type { DeleteSettlement } from "../../application/use-cases/settlements/delete-settlement.js";
import type { GetSettlementHistory } from "../../application/use-cases/settlements/get-settlement-history.js";
import type { GetSettlement } from "../../application/use-cases/settlements/get-settlement.js";
import type { ListSettlements } from "../../application/use-cases/settlements/list-settlements.js";
import type { SettleDebt } from "../../application/use-cases/settlements/settle-debt.js";
import type { TransitionSettlement } from "../../application/use-cases/settlements/transition-settlement.js";
import type { UpdateSettlement } from "../../application/use-cases/settlements/update-settlement.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createSettlementSchema,
    isStatusChangeBody,
    settleDebtSchema,
    settlementListQuerySchema,
    settlementStatusChangeSchema,
    settlementTransitionSchema,
    updateSettlementSchema,
} from "../schemas/settlement-schemas.js";
import { serializePage, serializeSettlement, serializeSettlementTransition } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface SettlementsControllerDependencies {
    listSettlements: ListSettlements;
    getSettlement: GetSettlement;
    createSettlement: CreateSettlement;
    updateSettlement: UpdateSettlement;
    deleteSettlement: DeleteSettlement;
    settleDebt: SettleDebt;
    transitionSettlement: TransitionSettlement;
    getSettlementHistory: GetSettlementHistory;
}

export class SettlementsController {
    constructor(private readonly deps: SettlementsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, pendiente, ...filters } = parseSearchQuery(
            settlementListQuerySchema,
            req.query,
        );
        const result = await this.deps.listSettlements.execute({
            context,
            groupId: grupo,
            pending: pendiente,
            ...filters,
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeSettlement));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const settlement = await this.deps.getSettlement.execute({
            context,
            settlementId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeSettlement(settlement));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createSettlementSchema, req.body);
        res.status(201).json(serializeSettlement(await this.deps.createSettlement.execute({ context, ...body })));
    });

    settle = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(settleDebtSchema, req.body);
        const { settlement, remaining } = await this.deps.settleDebt.execute({ context, ...body });
        res.status(201).json({ ...serializeSettlement(settlement), remainingInCents: remaining.amountInCents });
    });

    transitionTo(target: SettlementStatus): RequestHandler {
        return asyncHandler(async (req: Request, res: Response) => {
            const context = getAuthenticatedContext(req);
            // Sin cuerpo (req.body undefined) equivale a {}.
            const { notes } = parseBody(settlementTransitionSchema, req.body ?? {});
            const settlement = await this.deps.transitionSettlement.execute({
                context,
                settlementId: routeParams(idParams, req).id,
                target,
                notes,
            });
            res.status(200).json(serializeSettlement(settlement));
        });
    }

    history = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const entries = await this.deps.getSettlementHistory.execute({
            context,
            settlementId: routeParams(idParams, req).id,
        });
        res.status(200).json({ data: entries.map(serializeSettlementTransition) });
    });

    private async applyStatusChange(req: Request, res: Response): Promise<void> {
        const context = getAuthenticatedContext(req);
        const { estado, notes } = parseBody(settlementStatusChangeSchema, req.body);
        const settlement = await this.deps.transitionSettlement.execute({
            context,
            settlementId: routeParams(idParams, req).id,
            target: estado,
            notes,
        });
        res.status(200).json(serializeSettlement(settlement));
    }

    changeStatus = asyncHandler((req: Request, res: Response) => this.applyStatusChange(req, res));

    // Un cuerpo con `estado` es una transición y el resto una edición; mezclarlos cae en el esquema de transición, que
    // es estricto y rechaza los campos de edición.
    update = asyncHandler(async (req: Request, res: Response) => {
        if (isStatusChangeBody(req.body)) {
            await this.applyStatusChange(req, res);
            return;
        }
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateSettlementSchema, req.body);
        const settlement = await this.deps.updateSettlement.execute({
            context,
            settlementId: routeParams(idParams, req).id,
            changes,
        });
        res.status(200).json(serializeSettlement(settlement));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteSettlement.execute({ context, settlementId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
