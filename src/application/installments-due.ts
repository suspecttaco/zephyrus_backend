import { nextCutOffDate } from "../domain/card-cutoff.js";
import type { CivilDate } from "../domain/civil-date.js";
import { daysBetween } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";

// Lo que cargará el próximo corte: las activas cuya fecha de cargo no pasa de ese corte. Las de datos previos sin
// calendario cuentan porque el barrido las agenda justo en el primer corte posterior a hoy.
export function installmentsDueAtCutOff(
    account: Pick<Account, "cutOffDay">,
    purchases: readonly InstallmentPurchase[],
    today: CivilDate,
): number {
    let total = 0;
    for (const purchase of purchases) {
        if (!purchase.isActive) continue;
        const cutOff = nextCutOffDate(account.cutOffDay ?? purchase.chargeDay, today);
        const due = purchase.nextChargeDate === null || daysBetween(purchase.nextChargeDate, cutOff) >= 0;
        if (due) total += purchase.nextChargeAmount.amountInCents;
    }
    return total;
}
