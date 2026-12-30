import type { Request, Response } from "express";
import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import type { Movement } from "../../domain/entities/movement.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import type { EditInstallmentPurchase } from "../../application/use-cases/installment-purchases/edit-installment-purchase.js";
import type { CancelInstallmentPurchase } from "../../application/use-cases/cancel-installment-purchase.js";
import type { AdvanceInstallmentsForOwner } from "../../application/use-cases/installment-purchases/advance-installments-for-owner.js";
import type { ChangeInstallmentPostingDate } from "../../application/use-cases/installment-purchases/change-installment-posting-date.js";
import type { PreviewInstallmentPurchase } from "../../application/use-cases/installment-purchases/preview-installment-purchase.js";
import type { CreateInstallmentPurchaseForOwner } from "../../application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import type { GetInstallmentPurchasesSummary } from "../../application/use-cases/installment-purchases/get-installment-purchases-summary.js";
import type { GetInstallmentPurchase } from "../../application/use-cases/installment-purchases/get-installment-purchase.js";
import type { ListInstallmentPurchases } from "../../application/use-cases/installment-purchases/list-installment-purchases.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    advanceInstallmentsSchema,
    createInstallmentPurchaseSchema,
    editInstallmentPurchaseSchema,
    installmentPostingDateSchema,
    installmentPurchaseListQuerySchema,
} from "../schemas/installment-purchase-schemas.js";
import { cancelPurchaseSchema } from "../schemas/movement-schemas.js";
import {
    serializeInstallmentEdit,
    serializeInstallmentPurchase,
    serializeInstallmentPurchaseListItem,
    serializeMovement,
    serializePostingDateChange,
    serializePage,
} from "../serializers.js";
import type { InstallmentPaymentResultDto } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface InstallmentPurchasesControllerDependencies {
    createInstallmentPurchase: CreateInstallmentPurchaseForOwner;
    previewInstallmentPurchase: PreviewInstallmentPurchase;
    changePostingDate: ChangeInstallmentPostingDate;
    editInstallmentPurchase: EditInstallmentPurchase;
    advanceInstallments: AdvanceInstallmentsForOwner;
    getInstallmentPurchase: GetInstallmentPurchase;
    listInstallmentPurchases: ListInstallmentPurchases;
    getInstallmentPurchasesSummary: GetInstallmentPurchasesSummary;
    cancelInstallmentPurchase: CancelInstallmentPurchase;
    unitOfWork: UnitOfWork;
}

function paymentResult(result: { purchase: InstallmentPurchase; movement: Movement }): InstallmentPaymentResultDto {
    return {
        purchase: serializeInstallmentPurchase(result.purchase),
        movement: serializeMovement(result.movement),
    };
}

export class InstallmentPurchasesController {
    constructor(private readonly deps: InstallmentPurchasesControllerDependencies) {}

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createInstallmentPurchaseSchema, req.body);
        const purchase = await this.deps.createInstallmentPurchase.execute({ context, ...body });
        res.status(201).json(serializeInstallmentPurchase(purchase));
    });

    preview = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createInstallmentPurchaseSchema, req.body);
        res.status(200).json(await this.deps.previewInstallmentPurchase.execute({ context, ...body }));
    });

    changePostingDate = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { postedDate } = parseBody(installmentPostingDateSchema, req.body);
        const purchaseId = routeParams(idParams, req).id;
        const result = await this.deps.changePostingDate.execute({ context, purchaseId, postedDate });
        res.status(200).json(serializePostingDateChange(result));
    });

    previewPostingDate = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { postedDate } = parseBody(installmentPostingDateSchema, req.body);
        const purchaseId = routeParams(idParams, req).id;
        const result = await this.deps.changePostingDate.preview({ context, purchaseId, postedDate });
        res.status(200).json(serializePostingDateChange(result));
    });

    edit = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(editInstallmentPurchaseSchema, req.body);
        const purchaseId = routeParams(idParams, req).id;
        const result = await this.deps.editInstallmentPurchase.execute({ context, purchaseId, ...body });
        res.status(200).json(serializeInstallmentEdit(result));
    });

    previewEdit = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(editInstallmentPurchaseSchema, req.body);
        const purchaseId = routeParams(idParams, req).id;
        const result = await this.deps.editInstallmentPurchase.preview({ context, purchaseId, ...body });
        res.status(200).json(serializeInstallmentEdit(result));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { cuenta, activa, ...query } = parseSearchQuery(installmentPurchaseListQuerySchema, req.query);
        const result = await this.deps.listInstallmentPurchases.execute({
            context,
            accountId: cuenta,
            active: activa,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeInstallmentPurchaseListItem));
    });

    summary = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        res.status(200).json(await this.deps.getInstallmentPurchasesSummary.execute({ context }));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const purchase = await this.deps.getInstallmentPurchase.execute({
            context,
            purchaseId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeInstallmentPurchase(purchase));
    });

    advance = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(advanceInstallmentsSchema, req.body);
        const purchaseId = routeParams(idParams, req).id;
        const result = await this.deps.advanceInstallments.execute(
            "count" in body ? { context, purchaseId, count: body.count } : { context, purchaseId, ...body },
        );
        res.status(200).json(paymentResult(result));
    });

    cancel = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(cancelPurchaseSchema, req.body ?? {});
        const purchase = await this.deps.unitOfWork.run(() =>
            this.deps.cancelInstallmentPurchase.execute({ purchaseId: routeParams(idParams, req).id, context }),
        );
        res.status(200).json(serializeInstallmentPurchase(purchase));
    });
}
