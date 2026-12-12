import { nextCutOffDate, previousCutOffDate } from "./card-cutoff.js";
import { addDays, daysBetween, type CivilDate } from "./civil-date.js";
import { PurchaseCycle } from "./enums.js";
import type { StatementAccount } from "./statement-cutoff.js";

export type CycleAccount = StatementAccount & { cutOffDay: number };

export interface CycleRange {
    cutOffDate: CivilDate;
    start: CivilDate;
    endExclusive: CivilDate;
    end: CivilDate;
}

// Deriva el rango con las mismas primitivas que `statementCutOffFor`; una prueba de propiedad los ata.
export function cycleRange(account: CycleAccount, cutOffDate: CivilDate): CycleRange {
    const previous = previousCutOffDate(account.cutOffDay, cutOffDate);
    const closing = account.cutOffDayPurchaseCycle === PurchaseCycle.CLOSING;
    const start = closing ? addDays(previous, 1) : previous;
    const endExclusive = closing ? addDays(cutOffDate, 1) : cutOffDate;
    return { cutOffDate, start, endExclusive, end: addDays(endExclusive, -1) };
}

export function isCutOffDate(account: CycleAccount, date: CivilDate): boolean {
    return daysBetween(nextCutOffDate(account.cutOffDay, date), date) === 0;
}

export function adjacentCycles(account: CycleAccount, cutOffDate: CivilDate): { previous: CivilDate; next: CivilDate } {
    return {
        previous: previousCutOffDate(account.cutOffDay, cutOffDate),
        next: nextCutOffDate(account.cutOffDay, addDays(cutOffDate, 1)),
    };
}

// Una mensualidad pertenece al estado que cierra el día de su cargo, sin importar el ciclo de compra.
export function cycleOfInstallmentCharge(account: CycleAccount, chargeDate: CivilDate): CivilDate {
    return nextCutOffDate(account.cutOffDay, chargeDate);
}
