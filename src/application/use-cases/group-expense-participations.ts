import type { Expense } from "../../domain/entities/expense.js";
import type { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";

export async function participationsByExpense(
    repository: IExpenseParticipationRepository,
    expenses: readonly Expense[],
): Promise<Map<string, ExpenseParticipation[]>> {
    const grouped = new Map<string, ExpenseParticipation[]>();
    for (const participation of await repository.findByExpenseIds(expenses.map((expense) => expense.id))) {
        const list = grouped.get(participation.expenseId) ?? [];
        list.push(participation);
        grouped.set(participation.expenseId, list);
    }
    return grouped;
}

// La parte de un gasto que no se asignó a nadie la absorbe el pagador: así los saldos de cada gasto suman cero.
export function implicitPayerShareInCents(expense: Expense, participations: readonly ExpenseParticipation[]): number {
    const assigned = participations.reduce((sum, share) => sum + share.amount.amountInCents, 0);
    return Math.max(0, expense.amount.amountInCents - assigned);
}
