import { AccountType } from "../../../domain/enums.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { todayIn } from "../../business-date.js";
import { summarizeInstallmentPurchases, type InstallmentPurchasesSummary } from "../../installments-summary.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";

export class GetInstallmentPurchasesSummary {
    constructor(
        private readonly accounts: IAccountRepository,
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    // Siempre las tarjetas del solicitante: ni el administrador global ve las ajenas.
    async execute(input: { context: AuthenticatedContext }): Promise<InstallmentPurchasesSummary> {
        const userId = input.context.ownerUserId;
        const today = todayIn(this.now(), await this.zones.forUser(userId));
        const cards = (await this.accounts.findByUser(userId)).filter((account) => account.type === AccountType.CREDIT);
        const ids = cards.map((card) => card.id);
        const [purchases, counts] =
            ids.length === 0
                ? [[], []]
                : await Promise.all([this.purchases.findActiveByAccounts(ids), this.purchases.countByAccounts(ids)]);
        return summarizeInstallmentPurchases({
            purchases,
            counts,
            accountNames: new Map(cards.map((card) => [card.id, card.name])),
            today,
        });
    }
}
