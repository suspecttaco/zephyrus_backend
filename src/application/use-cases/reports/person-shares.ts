import type { ExpenseFact, ShareFact } from "../../../domain/repositories/report-data-repository.js";

export interface PersonShare {
    userId: string;
    paidInCents: number;
    owedInCents: number;
}

// Definición única de «pagado» y «debido» del hogar: el pagador suma el gasto completo y la parte que nadie
// participó, y cada participación suma al deudor.
export function personShares(expenses: readonly ExpenseFact[], shares: readonly ShareFact[]): PersonShare[] {
    const people = new Map<string, PersonShare>();
    const personFor = (userId: string): PersonShare => {
        let person = people.get(userId);
        if (!person) {
            person = { userId, paidInCents: 0, owedInCents: 0 };
            people.set(userId, person);
        }
        return person;
    };

    const allocated = new Map<string, number>();
    for (const expense of expenses) allocated.set(expense.id, 0);
    for (const share of shares) {
        const current = allocated.get(share.expenseId);
        // Una participación cuyo gasto no vino en la lectura (carrera entre consultas) no se cuenta.
        if (current === undefined) continue;
        allocated.set(share.expenseId, current + share.amountInCents);
        personFor(share.userId).owedInCents += share.amountInCents;
    }
    for (const expense of expenses) {
        const payer = personFor(expense.paidBy);
        payer.paidInCents += expense.amountInCents;
        payer.owedInCents += Math.max(0, expense.amountInCents - (allocated.get(expense.id) ?? 0));
    }
    return [...people.values()].sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}
