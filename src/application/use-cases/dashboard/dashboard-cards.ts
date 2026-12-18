import { AccountType } from "../../../domain/enums.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import type { Account } from "../../../domain/entities/account.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { owedOfAccount, ownShareOf, type DebtIndex } from "../../../domain/own-vs-owed.js";
import { cardDebtOf } from "../../card-debt.js";
import { installmentsDueAtCutOff } from "../../installments-due.js";
import { paymentInfo } from "../../payment-info.js";
import { safeSum } from "../../safe-sum.js";
import type { CardCutoff } from "../list-card-cutoffs.js";
import type { DashboardCard } from "./dashboard-types.js";

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function paymentDeadlineOf(
    card: Pick<DashboardCard, "currentPaymentDueDate" | "nextPaymentDueDate">,
): string | null {
    return card.currentPaymentDueDate ?? card.nextPaymentDueDate;
}

function dueThisMonth(card: DashboardCard, month: string): number {
    const deadline = paymentDeadlineOf(card);
    if (deadline !== null && deadline.slice(0, 7) !== month) return 0;
    return card.usedCreditInCents;
}

// Una tarjeta sin día de corte no sale de ListCardCutoffs: se arma desde la cuenta con los campos de corte en null.
export function buildDashboardCards(input: {
    accounts: readonly Account[];
    purchases: readonly InstallmentPurchase[];
    cutoffs: readonly CardCutoff[];
    today: CivilDate;
    month: string;
    debts: DebtIndex;
}): DashboardCard[] {
    const cutoffOf = new Map(input.cutoffs.map((row) => [row.accountId, row]));
    const cards = input.accounts
        .filter((account) => account.type === AccountType.CREDIT)
        .map((account): DashboardCard => {
            const own = input.purchases.filter((purchase) => purchase.accountId === account.id);
            const debt = cardDebtOf(account, own);
            const cutoff = cutoffOf.get(account.id);
            const owedToMeInCents = owedOfAccount(input.debts, account.id);
            const balanceInCents = account.currentBalance.amountInCents;
            const base = {
                accountId: account.id,
                name: account.name,
                usedCreditInCents: Math.max(balanceInCents, 0),
                installmentDebtInCents: debt.installmentDebtInCents,
                totalDebtInCents: debt.totalDebtInCents,
                dueThisMonthInCents: 0,
                owedToMeInCents,
                ownShareInCents: ownShareOf(debt.totalDebtInCents, owedToMeInCents),
            };
            const card: DashboardCard = cutoff
                ? {
                      ...base,
                      cutOffDay: cutoff.cutOffDay,
                      nextCutOffDate: cutoff.nextCutOffDate,
                      daysUntilCutOff: cutoff.daysUntilCutOff,
                      paymentDueDays: cutoff.paymentDueDays,
                      currentPaymentDueDate: cutoff.currentPaymentDueDate,
                      nextPaymentDueDate: cutoff.nextPaymentDueDate,
                      daysUntilPaymentDue: cutoff.daysUntilPaymentDue,
                      creditLimitInCents: cutoff.creditLimitInCents,
                      availableCreditInCents: cutoff.availableCreditInCents,
                      installmentsDueAtCutOffInCents: cutoff.installmentsDueAtCutOffInCents,
                  }
                : {
                      ...base,
                      cutOffDay: null,
                      nextCutOffDate: null,
                      daysUntilCutOff: null,
                      ...paymentInfo(account, input.today),
                      creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
                      availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
                      installmentsDueAtCutOffInCents: installmentsDueAtCutOff(account, own, input.today),
                  };
            return { ...card, dueThisMonthInCents: dueThisMonth(card, input.month) };
        });
    return cards.sort((a, b) => {
        const left = paymentDeadlineOf(a);
        const right = paymentDeadlineOf(b);
        if (left !== right) {
            if (left === null) return 1;
            if (right === null) return -1;
            return compareText(left, right);
        }
        return compareText(a.name, b.name) || compareText(a.accountId, b.accountId);
    });
}

export function cardsDueThisMonth(cards: readonly DashboardCard[]): number {
    return safeSum(cards.map((card) => card.dueThisMonthInCents));
}
