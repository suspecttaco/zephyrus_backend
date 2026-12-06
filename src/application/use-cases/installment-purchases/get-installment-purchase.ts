import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class GetInstallmentPurchase {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; purchaseId: string }): Promise<InstallmentPurchase> {
        const purchase = await this.purchases.findById(input.purchaseId);
        if (!purchase) throw new NotFoundError("installment purchase not found");
        await requireOwnedAccount(this.accounts, purchase.accountId, input.context.ownerUserId);
        return purchase;
    }
}
