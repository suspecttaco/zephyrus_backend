import { addDays, type CivilDate } from "../domain/civil-date.js";
import { nextCutOffDate } from "../domain/card-cutoff.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import { cycleOfInstallmentCharge, type CycleAccount } from "../domain/statement-cycle.js";

export interface ScheduledCharge {
    chargeDate: CivilDate;
    amountInCents: number;
    installmentNumber: number;
    totalInstallments: number;
}

export type ChargeDecision = "include" | "skip" | "stop";

// Tope defensivo: una compra a plazos no tiene más de 360 mensualidades.
const MAX_PROJECTED_STEPS = 360;

// `decide` ve la fecha de cargo y el corte que la cierra; `stop` corta la iteración porque las fechas solo avanzan.
export function scheduledInstallmentCharges(
    card: CycleAccount,
    purchase: InstallmentPurchase,
    decide: (charge: { chargeDate: CivilDate; cycle: CivilDate }) => ChargeDecision,
): ScheduledCharge[] {
    const charges: ScheduledCharge[] = [];
    let chargeDate = purchase.nextChargeDate;
    if (chargeDate === null) return charges;
    const remaining = Math.min(purchase.remainingInstallments, MAX_PROJECTED_STEPS);
    for (let step = 0; step < remaining; step += 1) {
        const decision = decide({ chargeDate, cycle: cycleOfInstallmentCharge(card, chargeDate) });
        if (decision === "stop") break;
        if (decision === "include") {
            const isLast = step === purchase.remainingInstallments - 1;
            charges.push({
                chargeDate,
                amountInCents: isLast
                    ? purchase.monthlyPayment.amountInCents - purchase.partialPaidInCents
                    : purchase.monthlyPayment.amountInCents,
                installmentNumber: purchase.paidInstallments + 1 + step,
                totalInstallments: purchase.totalInstallments,
            });
        }
        chargeDate = nextCutOffDate(card.cutOffDay, addDays(chargeDate, 1));
    }
    return charges;
}
