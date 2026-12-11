import { addDays, type CivilDate } from "./civil-date.js";
import type { Account } from "./entities/account.js";
import { PurchaseCycle } from "./enums.js";
import { firstChargeDate } from "./installment-schedule.js";

export interface StatementCycle {
    cutOffDate: CivilDate;
    paymentDueDate: CivilDate | null;
}

export type StatementAccount = Pick<Account, "cutOffDay" | "cutOffDayPurchaseCycle" | "paymentDueDays">;

// Única regla de «a qué corte cuenta un cargo»: compone la de las mensualidades MSI para que ambas coincidan.
export function statementCutOffFor(account: StatementAccount, effective: CivilDate): StatementCycle | null {
    if (account.cutOffDay === null) return null;
    const cutOffDate = firstChargeDate(
        account.cutOffDay,
        effective,
        account.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT,
    );
    return {
        cutOffDate,
        paymentDueDate: account.paymentDueDays === null ? null : addDays(cutOffDate, account.paymentDueDays),
    };
}
