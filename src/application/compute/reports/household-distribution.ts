import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { compareIds, percentOf } from "./shared.js";

export function householdDistribution({
    expenses,
    shares,
}: ComputeInput<"reports.household-distribution">): ComputeOutput<"reports.household-distribution"> {
    let totalInCents = 0;
    const categories = new Map<string, { count: number; totalInCents: number }>();
    const people = new Map<string, { paidInCents: number; owedInCents: number }>();
    const personFor = (userId: string) => {
        let person = people.get(userId);
        if (!person) {
            person = { paidInCents: 0, owedInCents: 0 };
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
        totalInCents += expense.amountInCents;
        const category = categories.get(expense.categoryId) ?? { count: 0, totalInCents: 0 };
        category.count += 1;
        category.totalInCents += expense.amountInCents;
        categories.set(expense.categoryId, category);
        const payer = personFor(expense.paidBy);
        payer.paidInCents += expense.amountInCents;
        // Lo no asignado a participantes lo absorbe el pagador, igual que en el balance del hogar.
        payer.owedInCents += Math.max(0, expense.amountInCents - (allocated.get(expense.id) ?? 0));
    }

    return {
        expenseCount: expenses.length,
        totalInCents,
        byCategory: [...categories]
            .map(([categoryId, { count, totalInCents: total }]) => ({
                categoryId,
                count,
                totalInCents: total,
                percent: percentOf(total, totalInCents),
            }))
            .sort((a, b) => b.totalInCents - a.totalInCents || compareIds(a.categoryId, b.categoryId)),
        byPerson: [...people]
            .map(([userId, { paidInCents, owedInCents }]) => ({ userId, paidInCents, owedInCents }))
            .sort((a, b) => b.paidInCents - a.paidInCents || compareIds(a.userId, b.userId)),
    };
}
