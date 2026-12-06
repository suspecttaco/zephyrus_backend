import { paymentWindow } from "../domain/card-cutoff.js";
import type { CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";

export interface PaymentInfo {
    paymentDueDays: number | null;
    nextPaymentDueDate: string | null;
    currentPaymentDueDate: string | null;
    daysUntilPaymentDue: number | null;
}

export function paymentInfo(account: Account, today: CivilDate): PaymentInfo {
    if (account.cutOffDay === null || account.paymentDueDays === null) {
        return {
            paymentDueDays: null,
            nextPaymentDueDate: null,
            currentPaymentDueDate: null,
            daysUntilPaymentDue: null,
        };
    }
    const window = paymentWindow(account.cutOffDay, account.paymentDueDays, today);
    return {
        paymentDueDays: account.paymentDueDays,
        nextPaymentDueDate: window.nextPaymentDueDate,
        currentPaymentDueDate: window.currentPaymentDueDate,
        daysUntilPaymentDue: window.daysUntilPaymentDue,
    };
}
