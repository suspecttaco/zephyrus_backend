import { nextCutOffDate } from "./card-cutoff.js";
import { addDays, daysBetween, type CivilDate } from "./civil-date.js";
import { PurchaseCycle } from "./enums.js";

// NEXT: una compra hecha el día del corte entra al ciclo siguiente; CLOSING: entra al ciclo que cierra ese día.
export function firstChargeDate(chargeDay: number, purchaseDate: CivilDate, cycle: PurchaseCycle): CivilDate {
    const onOrAfter = nextCutOffDate(chargeDay, purchaseDate);
    if (cycle === PurchaseCycle.CLOSING || daysBetween(purchaseDate, onOrAfter) > 0) return onOrAfter;
    return nextCutOffDate(chargeDay, addDays(onOrAfter, 1));
}

export function nextChargeDateAfter(chargeDay: number, previous: CivilDate): CivilDate {
    return nextCutOffDate(chargeDay, addDays(previous, 1));
}
