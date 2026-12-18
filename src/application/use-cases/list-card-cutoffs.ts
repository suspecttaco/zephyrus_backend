import { cutOffInfo } from "../../domain/card-cutoff.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import { installmentsDueAtCutOff } from "../installments-due.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { paymentInfo, type PaymentInfo } from "../payment-info.js";
import type { RequestContext } from "../request-context.js";

export interface CardCutoff extends PaymentInfo {
    accountId: string;
    name: string;
    type: string;
    cutOffDay: number;
    nextCutOffDate: string;
    daysUntilCutOff: number;
    balanceInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    installmentsDueAtCutOffInCents: number;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class ListCardCutoffs {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    // Siempre las cuentas del solicitante: ni el administrador global ve las ajenas.
    async execute(input: { context: RequestContext; withinDays?: number }): Promise<CardCutoff[]> {
        const today = todayIn(this.now(), await this.zones.forUser(input.context.ownerUserId));
        const accounts = await this.accountRepository.findByUser(input.context.ownerUserId);
        const cards = accounts.filter((account) => account.cutOffDay !== null);
        const purchases = await this.installmentPurchaseRepository.findActiveByAccounts(cards.map((card) => card.id));
        const rows: CardCutoff[] = [];
        for (const account of accounts) {
            if (account.cutOffDay === null) continue;
            const info = cutOffInfo(account.cutOffDay, today);
            if (input.withinDays !== undefined && info.daysUntilCutOff > input.withinDays) continue;
            rows.push({
                accountId: account.id,
                name: account.name,
                type: account.type,
                cutOffDay: account.cutOffDay,
                nextCutOffDate: info.nextCutOffDate,
                daysUntilCutOff: info.daysUntilCutOff,
                balanceInCents: account.currentBalance.amountInCents,
                creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
                availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
                installmentsDueAtCutOffInCents: installmentsDueAtCutOff(
                    account,
                    purchases.filter((purchase) => purchase.accountId === account.id),
                    today,
                ),
                ...paymentInfo(account, today),
            });
        }
        return rows.sort(
            (a, b) =>
                compare(a.nextCutOffDate, b.nextCutOffDate) ||
                compare(a.name, b.name) ||
                compare(a.accountId, b.accountId),
        );
    }
}
