import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { PayInstallment } from "../pay-installment.js";

export class PayInstallmentForOwner {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly pay: PayInstallment,
    ) {}

    async execute(input: { context: AuthenticatedContext; purchaseId: string }): Promise<never> {
        const seen = await this.purchases.findById(input.purchaseId);
        if (!seen) throw new NotFoundError("installment purchase not found");
        await requireOwnedAccount(this.accounts, seen.accountId, input.context.ownerUserId);
        return this.pay.execute({ purchaseId: seen.id });
    }
}
