import { addDays, civilToIso, daysBetween, effectiveCutOffDay, type CivilDate } from "./civil-date.js";
import { DomainValidationError } from "./errors.js";

export interface CutOffInfo {
    nextCutOffDate: string;
    daysUntilCutOff: number;
}

function assertCutOffDay(cutOffDay: number): void {
    if (!Number.isInteger(cutOffDay) || cutOffDay < 1 || cutOffDay > 31) {
        throw new DomainValidationError("cutOffDay must be an integer between 1 and 31");
    }
}

export function nextCutOffDate(cutOffDay: number, today: CivilDate): CivilDate {
    assertCutOffDay(cutOffDay);
    const thisMonth = effectiveCutOffDay(cutOffDay, today.year, today.month);
    if (thisMonth >= today.day) return { year: today.year, month: today.month, day: thisMonth };
    const year = today.month === 12 ? today.year + 1 : today.year;
    const month = today.month === 12 ? 1 : today.month + 1;
    return { year, month, day: effectiveCutOffDay(cutOffDay, year, month) };
}

export function cutOffInfo(cutOffDay: number, today: CivilDate): CutOffInfo {
    const next = nextCutOffDate(cutOffDay, today);
    return { nextCutOffDate: civilToIso(next), daysUntilCutOff: daysBetween(today, next) };
}

export function previousCutOffDate(cutOffDay: number, today: CivilDate): CivilDate {
    assertCutOffDay(cutOffDay);
    const thisMonth = effectiveCutOffDay(cutOffDay, today.year, today.month);
    if (thisMonth < today.day) return { year: today.year, month: today.month, day: thisMonth };
    const year = today.month === 1 ? today.year - 1 : today.year;
    const month = today.month === 1 ? 12 : today.month - 1;
    return { year, month, day: effectiveCutOffDay(cutOffDay, year, month) };
}

export interface PaymentWindow {
    currentCutOffDate: string;
    currentPaymentDueDate: string | null;
    daysUntilPaymentDue: number | null;
    nextCutOffDate: string;
    nextPaymentDueDate: string;
}

export function paymentWindow(cutOffDay: number, paymentDueDays: number, today: CivilDate): PaymentWindow {
    if (!Number.isInteger(paymentDueDays) || paymentDueDays < 1 || paymentDueDays > 28) {
        throw new DomainValidationError("paymentDueDays must be an integer between 1 and 28");
    }
    const current = previousCutOffDate(cutOffDay, today);
    const currentDue = addDays(current, paymentDueDays);
    const remaining = daysBetween(today, currentDue);
    const open = remaining >= 0;
    return {
        currentCutOffDate: civilToIso(current),
        currentPaymentDueDate: open ? civilToIso(currentDue) : null,
        daysUntilPaymentDue: open ? remaining : null,
        nextCutOffDate: civilToIso(nextCutOffDate(cutOffDay, today)),
        nextPaymentDueDate: civilToIso(addDays(nextCutOffDate(cutOffDay, today), paymentDueDays)),
    };
}
