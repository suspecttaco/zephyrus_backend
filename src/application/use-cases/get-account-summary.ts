import { civilToIso } from "../../domain/civil-date.js";
import { cutOffInfo } from "../../domain/card-cutoff.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../domain/repositories/personal-debt-repository.js";
import { indexActiveDebts } from "../../domain/own-vs-owed.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { cardDebtOf } from "../card-debt.js";
import { installmentsDueNextOpening } from "../installments-due.js";
import { ownVsOwedOf } from "../own-vs-owed.js";
import { paymentInfo, type PaymentInfo } from "../payment-info.js";
import { requireOwnedAccount } from "../require-owned-account.js";
import type { RequestContext } from "../request-context.js";

export interface PendingInstallmentSummary {
    purchaseId: string;
    description: string;
    totalInstallments: number;
    paidInstallments: number;
    advancedInstallments: number;
    remainingInstallments: number;
    monthlyPaymentInCents: number;
    partialPaidInCents: number;
    nextChargeAmountInCents: number;
    remainingDebtInCents: number;
    startDate: Date;
    nextChargeDate: string | null;
}

export interface AccountSummary extends PaymentInfo {
    accountId: string;
    name: string;
    type: string;
    balanceInCents: number;
    balanceInFavorInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    installmentDebtInCents: number;
    totalDebtInCents: number;
    cutOffDay: number | null;
    nextCutOffDate: string | null;
    daysUntilCutOff: number | null;
    nextInstallmentsTotalInCents: number;
    pendingInstallments: PendingInstallmentSummary[];
    owedToMeInCents: number;
    ownShareInCents: number | null;
}

export class GetAccountSummary {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly personalDebtRepository: Pick<IPersonalDebtRepository, "findActiveByCreditor">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    // Tres lecturas sin bloqueo ni transaccion: el resumen puede ver el estado previo o el posterior a una escritura, nunca uno invalido.
    async execute(input: { accountId: string; context: RequestContext }): Promise<AccountSummary> {
        const account = await requireOwnedAccount(this.accountRepository, input.accountId, input.context.ownerUserId);
        const purchases = await this.installmentPurchaseRepository.findByAccount(account.id);
        const debts = await this.personalDebtRepository.findActiveByCreditor(input.context.ownerUserId);
        const pendingInstallments = purchases
            .filter((purchase) => purchase.isActive)
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map((purchase) => ({
                purchaseId: purchase.id,
                description: purchase.description,
                totalInstallments: purchase.totalInstallments,
                paidInstallments: purchase.paidInstallments,
                advancedInstallments: purchase.advancedInstallments,
                remainingInstallments: purchase.remainingInstallments,
                monthlyPaymentInCents: purchase.monthlyPayment.amountInCents,
                partialPaidInCents: purchase.partialPaidInCents,
                nextChargeAmountInCents: purchase.nextChargeAmount.amountInCents,
                remainingDebtInCents: purchase.remainingDebt.amountInCents,
                startDate: purchase.startDate,
                nextChargeDate: purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate),
            }));

        const balanceInCents = account.currentBalance.amountInCents;
        const { installmentDebtInCents, totalDebtInCents } = cardDebtOf(
            account,
            purchases.filter((purchase) => purchase.isActive),
        );
        const ownVsOwed = ownVsOwedOf(account, indexActiveDebts(debts), totalDebtInCents);
        const today = todayIn(this.now(), await this.zones.forUser(account.userId));
        const cutOff = account.cutOffDay === null ? null : cutOffInfo(account.cutOffDay, today);
        return {
            accountId: account.id,
            name: account.name,
            type: account.type,
            balanceInCents,
            balanceInFavorInCents: account.balanceInFavor.amountInCents,
            creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
            availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
            installmentDebtInCents,
            totalDebtInCents,
            cutOffDay: account.cutOffDay,
            nextCutOffDate: cutOff ? cutOff.nextCutOffDate : null,
            daysUntilCutOff: cutOff ? cutOff.daysUntilCutOff : null,
            ...paymentInfo(account, today),
            nextInstallmentsTotalInCents: installmentsDueNextOpening(account, purchases, today),
            pendingInstallments,
            ...ownVsOwed,
        };
    }
}
