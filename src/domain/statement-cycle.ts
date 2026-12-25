import { nextCutOffDate, previousCutOffDate } from "./card-cutoff.js";
import { addDays, daysBetween, type CivilDate } from "./civil-date.js";
import { PurchaseCycle } from "./enums.js";
import { statementCutOffFor, type StatementAccount } from "./statement-cutoff.js";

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

export function cycleContaining(account: CycleAccount, date: CivilDate): CycleRange {
    const cycle = statementCutOffFor(account, date);
    if (cycle === null) throw new Error("a card with cutOffDay always has a statement cycle");
    return cycleRange(account, cycle.cutOffDate);
}

export function nextCycleOpening(account: CycleAccount, date: CivilDate): CivilDate {
    return cycleContaining(account, date).endExclusive;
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

// Solo para cargos anteriores a la carga al abrir el ciclo: pertenecen al estado que cierra el día de su cargo.
export function cycleOfInstallmentCharge(account: CycleAccount, chargeDate: CivilDate): CivilDate {
    return nextCutOffDate(account.cutOffDay, chargeDate);
}
