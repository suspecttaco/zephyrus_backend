import { civilToIso } from "../../domain/civil-date.js";
import { cutOffInfo } from "../../domain/card-cutoff.js";
import { AccountType } from "../../domain/enums.js";
import { DomainValidationError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import { todayIn } from "../business-date.js";
import { installmentsDueAtCutOff } from "../installments-due.js";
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
}

function safeSum(values: number[]): number {
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!Number.isSafeInteger(total)) throw new DomainValidationError("summary totals exceed the safe integer range");
    return total;
}

export class GetAccountSummary {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly now: () => Date = () => new Date(),
    ) {}

    // Dos lecturas sin bloqueo ni transaccion: el resumen puede ver el estado previo o el posterior a una escritura, nunca uno invalido.
    async execute(input: { accountId: string; context: RequestContext }): Promise<AccountSummary> {
        const account = await requireOwnedAccount(this.accountRepository, input.accountId, input.context.ownerUserId);
        const purchases = await this.installmentPurchaseRepository.findByAccount(account.id);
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
        const installmentDebtInCents = safeSum(pendingInstallments.map((p) => p.remainingDebtInCents));
        const isCredit = account.type === AccountType.CREDIT;
        const today = todayIn(this.now());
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
            totalDebtInCents: isCredit ? safeSum([Math.max(balanceInCents, 0), installmentDebtInCents]) : 0,
            cutOffDay: account.cutOffDay,
            nextCutOffDate: cutOff ? cutOff.nextCutOffDate : null,
            daysUntilCutOff: cutOff ? cutOff.daysUntilCutOff : null,
            ...paymentInfo(account, today),
            nextInstallmentsTotalInCents: installmentsDueAtCutOff(account, purchases, today),
            pendingInstallments,
        };
    }
}
