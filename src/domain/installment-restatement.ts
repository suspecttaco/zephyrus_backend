import { InvalidInstallmentPurchaseError } from "./errors.js";

export interface Restatement {
    monthlyPaymentInCents: number;
    // Importe de cada cargo que sobrevive, en orden de mensualidad.
    chargeAmounts: number[];
    removedCount: number;
    advancedInstallments: number;
    partialPaidInCents: number;
}

export type RestatementOutcome = Restatement | { minimumTotalInCents: number };

// La compra queda como si se hubiera registrado con los valores nuevos; lo adelantado es dinero ya salido y se conserva.
export function restateInstallments(input: {
    totalInCents: number;
    installments: number;
    charged: number;
    advancedInCents: number;
}): RestatementOutcome {
    const { totalInCents, installments, charged, advancedInCents } = input;
    const monthly = Number((BigInt(totalInCents) + BigInt(installments) - 1n) / BigInt(installments));
    const committed = monthly * installments;
    if (!Number.isSafeInteger(committed)) {
        throw new InvalidInstallmentPurchaseError("amounts and installments must be safe integers");
    }
    const kept = Math.min(charged, installments);
    const covered = advancedInCents + kept * monthly;
    const chargeAmounts = Array.from({ length: kept }, () => monthly);
    const removedCount = charged - kept;
    if (covered < committed) {
        return {
            monthlyPaymentInCents: monthly,
            chargeAmounts,
            removedCount,
            advancedInstallments: Math.floor(advancedInCents / monthly),
            partialPaidInCents: advancedInCents % monthly,
        };
    }
    const excess = covered - committed;
    if (excess >= monthly || (excess > 0 && kept === 0)) {
        // Mensualidad más baja que aún absorbe los adelantos, y el menor total que la produce.
        const minimumMonthly =
            kept === 0
                ? Math.ceil(advancedInCents / installments)
                : Math.floor(advancedInCents / (installments - kept + 1)) + 1;
        return { minimumTotalInCents: installments * (minimumMonthly - 1) + 1 };
    }
    if (excess > 0) chargeAmounts[kept - 1] = monthly - excess;
    return {
        monthlyPaymentInCents: monthly,
        chargeAmounts,
        removedCount,
        advancedInstallments: installments - kept,
        partialPaidInCents: 0,
    };
}
