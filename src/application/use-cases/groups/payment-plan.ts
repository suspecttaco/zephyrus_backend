import { compareIds } from "../../net-balances.js";
import { simplifyDebts } from "../simplify-debts.js";
import type { PersonNet, SimplifiedPayment } from "../simplify-debts.js";

// Entrada ordenada por id: simplifyDebts ordena de forma estable por monto, así los empates dependen solo de los ids.
export function paymentPlan(nets: readonly PersonNet[]): SimplifiedPayment[] {
    const payments = simplifyDebts([...nets].sort((a, b) => compareIds(a.userId, b.userId)));
    return payments.sort(
        (a, b) =>
            b.amountInCents - a.amountInCents ||
            compareIds(a.debtorId, b.debtorId) ||
            compareIds(a.creditorId, b.creditorId),
    );
}
