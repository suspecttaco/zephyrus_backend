import type { Request, Response } from "express";
import type { GetGroupDebts } from "../../application/use-cases/groups/get-group-debts.js";
import type { GetGroupNetBalances } from "../../application/use-cases/groups/get-group-net-balances.js";
import type { GetGroupBalance } from "../../application/use-cases/groups/get-group-balance.js";
import type { GetGroupLedgerPage } from "../../application/use-cases/groups/get-group-ledger-view.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseSearchQuery } from "../request-validation.js";
import { ledgerQuerySchema } from "../schemas/group-schemas.js";
import {
    serializeBalance,
    serializeLedgerEntry,
    serializeNetBalance,
    serializePage,
    serializeSimplifiedPayment,
} from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface GroupBalanceControllerDependencies {
    getGroupBalance: GetGroupBalance;
    getGroupNetBalances: GetGroupNetBalances;
    getGroupDebts: GetGroupDebts;
    getGroupLedger: GetGroupLedgerPage;
}

export class GroupBalanceController {
    constructor(private readonly deps: GroupBalanceControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const debts = await this.deps.getGroupBalance.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json({ data: debts.map(serializeBalance) });
    });

    balances = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const nets = await this.deps.getGroupNetBalances.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json({ data: nets.map(serializeNetBalance) });
    });

    debts = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const payments = await this.deps.getGroupDebts.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json({ data: payments.map(serializeSimplifiedPayment) });
    });

    ledger = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        // Valida antes de autorizar, como balance, resumen y los listados: el 400 no depende de la pertenencia.
        const query = parseSearchQuery(ledgerQuerySchema, req.query);
        const result = await this.deps.getGroupLedger.execute({
            context,
            groupId: routeParams(idParams, req).id,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeLedgerEntry));
    });
}
