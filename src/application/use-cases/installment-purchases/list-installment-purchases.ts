import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { AccountType } from "../../../domain/enums.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type {
    IInstallmentPurchaseRepository,
    InstallmentPurchaseSortField,
} from "../../../domain/repositories/installment-purchase-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface InstallmentPurchaseListItem {
    purchase: InstallmentPurchase;
    accountName: string;
}

export class ListInstallmentPurchases {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        accountId?: string;
        active?: boolean;
        query: PageQuery & SortQuery<InstallmentPurchaseSortField>;
    }): Promise<Page<InstallmentPurchaseListItem>> {
        const owned =
            input.accountId === undefined
                ? (await this.accounts.findByUser(input.context.ownerUserId)).filter(
                      (account) => account.type === AccountType.CREDIT,
                  )
                : [await requireOwnedAccount(this.accounts, input.accountId, input.context.ownerUserId)];
        if (owned.length === 0) return { items: [], total: 0 };
        const names = new Map(owned.map((account) => [account.id, account.name]));
        const page = await this.purchases.search({
            ...input.query,
            accountIds: owned.map((account) => account.id),
            active: input.active,
        });
        return {
            items: page.items.map((purchase) => ({ purchase, accountName: names.get(purchase.accountId) ?? "" })),
            total: page.total,
        };
    }
}
