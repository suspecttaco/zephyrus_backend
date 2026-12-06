import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type {
    IInstallmentPurchaseRepository,
    InstallmentPurchaseSortField,
} from "../../../domain/repositories/installment-purchase-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListInstallmentPurchases {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        accountId: string;
        active?: boolean;
        query: PageQuery & SortQuery<InstallmentPurchaseSortField>;
    }): Promise<Page<InstallmentPurchase>> {
        const account = await requireOwnedAccount(this.accounts, input.accountId, input.context.ownerUserId);
        return this.purchases.search({ ...input.query, accountId: account.id, active: input.active });
    }
}
