import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { Movement } from "../../../domain/entities/movement.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { AdvanceInstallments } from "../advance-installments.js";

export class AdvanceInstallmentsForOwner {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly advance: AdvanceInstallments,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    execute(
        input: {
            context: AuthenticatedContext;
            purchaseId: string;
        } & ({ count: number; amountInCents?: undefined } | { amountInCents: number; count?: undefined }),
    ): Promise<{ purchase: InstallmentPurchase; movement: Movement }> {
        return this.unitOfWork.run(async () => {
            const seen = await this.purchases.findById(input.purchaseId);
            if (!seen) throw new NotFoundError("installment purchase not found");
            await requireOwnedAccount(this.accounts, seen.accountId, input.context.ownerUserId);

            const movement = await this.advance.execute({ ...input, purchaseId: seen.id });
            const purchase = await this.purchases.findById(seen.id);
            if (!purchase) throw new NotFoundError("installment purchase not found");
            return { purchase, movement };
        });
    }
}
