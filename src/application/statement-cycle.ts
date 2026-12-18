import type { CivilDate } from "../domain/civil-date.js";
import type { Movement } from "../domain/entities/movement.js";
import { cycleOfInstallmentCharge, type CycleAccount } from "../domain/statement-cycle.js";
import { statementCutOffFor } from "../domain/statement-cutoff.js";
import { todayIn } from "./business-date.js";

// Depende del día civil de `date` en la zona del usuario, por eso vive aquí y no en el dominio.
export function effectiveDateOf(movement: Pick<Movement, "date" | "postedDate">, timeZone: string): CivilDate {
    return movement.postedDate ?? todayIn(movement.date, timeZone);
}

export function cycleOfMovement(
    account: CycleAccount,
    movement: Pick<Movement, "date" | "postedDate" | "installmentPurchaseId">,
    timeZone: string,
): CivilDate {
    if (movement.installmentPurchaseId !== null) {
        return cycleOfInstallmentCharge(account, todayIn(movement.date, timeZone));
    }
    const cycle = statementCutOffFor(account, effectiveDateOf(movement, timeZone));
    if (cycle === null) throw new Error("cycleOfMovement requires an account with cutOffDay");
    return cycle.cutOffDate;
}
