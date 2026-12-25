import { AccountType } from "../../../domain/enums.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import type { Account } from "../../../domain/entities/account.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { owedOfAccount, ownShareOf, type DebtIndex } from "../../../domain/own-vs-owed.js";
import { cardDebtOf } from "../../card-debt.js";
import { installmentsDueNextOpening } from "../../installments-due.js";
import { paymentInfo } from "../../payment-info.js";
import { safeSum } from "../../safe-sum.js";
import { NO_STATEMENT_INFO } from "../../statement-info.js";
import type { CardCutoff } from "../list-card-cutoffs.js";
import type { DashboardCard } from "./dashboard-types.js";

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function paymentDeadlineOf(
    card: Pick<DashboardCard, "currentPaymentDueDate" | "nextPaymentDueDate">,
): string | null {
    return card.currentPaymentDueDate ?? card.nextPaymentDueDate;
}

// Con estado cerrado la fecha que explica el monto es la de ese estado; sin él, la de la ventana de pago.
function deadlineOf(
    card: Pick<DashboardCard, "statementDueDate" | "currentPaymentDueDate" | "nextPaymentDueDate">,
): string | null {
    return card.statementDueDate ?? paymentDeadlineOf(card);
}

// Una tarjeta sin día de corte no sale de ListCardCutoffs: se arma desde la cuenta con los campos de corte en null.
export function buildDashboardCards(input: {
    accounts: readonly Account[];
    purchases: readonly InstallmentPurchase[];
    cutoffs: readonly CardCutoff[];
    today: CivilDate;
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
            const usedCreditInCents = Math.max(account.currentBalance.amountInCents, 0);
            const base = {
                accountId: account.id,
                name: account.name,
                usedCreditInCents,
                installmentDebtInCents: debt.installmentDebtInCents,
                totalDebtInCents: debt.totalDebtInCents,
                // Estado cerrado por pagar más lo gastado después del corte: toda la deuda cargada.
                dueThisMonthInCents: usedCreditInCents,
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
                      statementCutOffDate: cutoff.statementCutOffDate,
                      statementDueDate: cutoff.statementDueDate,
                      daysUntilStatementDue: cutoff.daysUntilStatementDue,
                      statementBalanceInCents: cutoff.statementBalanceInCents,
                      statementPaidInCents: cutoff.statementPaidInCents,
                      payableInCents: cutoff.payableInCents,
                      unbilledInCents: cutoff.unbilledInCents,
                  }
                : {
                      ...base,
                      cutOffDay: null,
                      nextCutOffDate: null,
                      daysUntilCutOff: null,
                      ...paymentInfo(account, input.today),
                      creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
                      availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
                      installmentsDueAtCutOffInCents: installmentsDueNextOpening(account, own, input.today),
                      ...NO_STATEMENT_INFO,
                  };
            return card;
        });
    return cards.sort((a, b) => {
        const left = deadlineOf(a);
        const right = deadlineOf(b);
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
