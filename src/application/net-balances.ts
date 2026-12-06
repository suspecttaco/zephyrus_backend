import type { CrossBalance } from "../domain/entities/cross-balance.js";
import type { PersonNet } from "./use-cases/simplify-debts.js";

export function compareIds(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

// Cada deuda suma +m al acreedor y -m al deudor, así que la suma de los netos es siempre 0.
export function netsFromCrossBalances(rows: readonly CrossBalance[], memberIds: readonly string[]): PersonNet[] {
    const nets = new Map<string, number>();
    for (const memberId of memberIds) nets.set(memberId.toLowerCase(), 0);
    for (const row of rows) {
        const debt = row.debt();
        if (!debt) continue;
        const cents = debt.amount.amountInCents;
        nets.set(debt.debtorId, (nets.get(debt.debtorId) ?? 0) - cents);
        nets.set(debt.creditorId, (nets.get(debt.creditorId) ?? 0) + cents);
    }
    return [...nets]
        .map(([userId, net]) => ({ userId, net }))
        .sort((a, b) => b.net - a.net || compareIds(a.userId, b.userId));
}
