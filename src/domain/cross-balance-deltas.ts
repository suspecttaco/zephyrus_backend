import { Money } from "./value-objects/money.js";

export interface CrossBalanceDelta {
    userAId: string;
    userBId: string;
    amount: Money;
}

export interface ExpenseShare {
    userId: string;
    amount: Money;
}

export function byPair(left: CrossBalanceDelta, right: CrossBalanceDelta): number {
    if (left.userAId !== right.userAId) return left.userAId < right.userAId ? -1 : 1;
    if (left.userBId !== right.userBId) return left.userBId < right.userBId ? -1 : 1;
    return 0;
}

export function pairOf(debtorId: string, creditorId: string, amount: Money): CrossBalanceDelta {
    const debtor = debtorId.toLowerCase();
    const creditor = creditorId.toLowerCase();
    if (debtor < creditor) return { userAId: debtor, userBId: creditor, amount };
    return { userAId: creditor, userBId: debtor, amount: Money.zero().subtract(amount) };
}

export function mergeDeltas(...sets: readonly (readonly CrossBalanceDelta[])[]): CrossBalanceDelta[] {
    const totals = new Map<string, CrossBalanceDelta>();
    for (const delta of sets.flat()) {
        const key = `${delta.userAId}|${delta.userBId}`;
        const previous = totals.get(key);
        totals.set(key, previous ? { ...previous, amount: previous.amount.add(delta.amount) } : delta);
    }
    return [...totals.values()].filter((delta) => !delta.amount.isZero()).sort(byPair);
}

export function negateDeltas(deltas: readonly CrossBalanceDelta[]): CrossBalanceDelta[] {
    return deltas.map((delta) => ({ ...delta, amount: Money.zero().subtract(delta.amount) }));
}

// La parte no asignada la absorbe el pagador, por eso solo generan deuda las participaciones ajenas y positivas.
export function expenseDeltas(paidBy: string, shares: readonly ExpenseShare[]): CrossBalanceDelta[] {
    const payer = paidBy.toLowerCase();
    const debts = shares
        .filter((share) => share.userId.toLowerCase() !== payer && !share.amount.isZero())
        .map((share) => pairOf(share.userId, payer, share.amount));
    return mergeDeltas(debts);
}
