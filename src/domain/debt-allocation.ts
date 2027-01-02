import { daysBetween } from "./civil-date.js";
import type { CivilDate } from "./civil-date.js";

export interface AllocationCandidate {
    debtId: string;
    date: Date;
    dueDate: CivilDate | null;
    remainingInCents: number;
    dueNowInCents: number;
}

export function isOverdue(dueDate: CivilDate | null, today: CivilDate): boolean {
    return dueDate !== null && daysBetween(dueDate, today) > 0;
}

export function inCollectionOrder<T extends AllocationCandidate>(debts: readonly T[], today: CivilDate): T[] {
    const overdueDays = (debt: T): number =>
        debt.dueDate !== null && isOverdue(debt.dueDate, today) ? daysBetween(debt.dueDate, today) : 0;
    return [...debts].sort(
        (a, b) =>
            overdueDays(b) - overdueDays(a) ||
            a.date.getTime() - b.date.getTime() ||
            (a.debtId < b.debtId ? -1 : a.debtId > b.debtId ? 1 : 0),
    );
}

// Dos pasadas: nada se adelanta a cuotas futuras mientras quede algo exigible en cualquier deuda.
export function allocateCollection(
    ordered: readonly AllocationCandidate[],
    amountInCents: number,
): Map<string, number> {
    const allocation = new Map<string, number>();
    let pending = amountInCents;
    const passes: ((debt: AllocationCandidate) => number)[] = [
        (debt) => debt.dueNowInCents,
        (debt) => debt.remainingInCents - debt.dueNowInCents,
    ];
    for (const portion of passes) {
        for (const debt of ordered) {
            const taken = Math.min(pending, portion(debt));
            if (taken <= 0) continue;
            allocation.set(debt.debtId, (allocation.get(debt.debtId) ?? 0) + taken);
            pending -= taken;
        }
    }
    return allocation;
}
