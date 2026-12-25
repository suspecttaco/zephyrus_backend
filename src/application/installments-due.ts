import { nextCutOffDate } from "../domain/card-cutoff.js";
import { daysBetween, type CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import { cycleContaining, nextCycleOpening, type CycleAccount } from "../domain/statement-cycle.js";

type DueAccount = Pick<Account, "cutOffDay" | "cutOffDayPurchaseCycle" | "paymentDueDays">;

const hasCutOff = (account: DueAccount): account is CycleAccount => account.cutOffDay !== null;

// Las de datos previos sin calendario cuentan siempre: el barrido las agenda en el ciclo en curso.
function sumDue(purchases: readonly InstallmentPurchase[], isDue: (date: CivilDate, chargeDay: number) => boolean) {
    let total = 0;
    for (const purchase of purchases) {
        if (!purchase.isActive) continue;
        const date = purchase.nextChargeDate;
        if (date === null || isDue(date, purchase.chargeDay)) total += purchase.nextChargeAmount.amountInCents;
    }
    return total;
}

// Lo que se cargará hasta la próxima apertura de ciclo, incluida.
export function installmentsDueNextOpening(
    account: DueAccount,
    purchases: readonly InstallmentPurchase[],
    today: CivilDate,
): number {
    return sumDue(purchases, (date, chargeDay) => {
        const limit = hasCutOff(account) ? nextCycleOpening(account, today) : nextCutOffDate(chargeDay, today);
        return daysBetween(date, limit) >= 0;
    });
}

// Lo pendiente que aún entra en el estado que cierra en el próximo corte.
export function installmentsPendingForCutOff(
    account: CycleAccount,
    purchases: readonly InstallmentPurchase[],
    today: CivilDate,
): number {
    const closing = nextCutOffDate(account.cutOffDay, today);
    return sumDue(purchases, (date) => daysBetween(cycleContaining(account, date).cutOffDate, closing) >= 0);
}
