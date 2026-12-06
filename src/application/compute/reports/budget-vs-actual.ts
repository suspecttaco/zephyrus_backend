import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { compareIds, percentOf } from "./shared.js";

export function budgetVsActual({
    window,
    budgets,
    expenses,
}: ComputeInput<"reports.budget-vs-actual">): ComputeOutput<"reports.budget-vs-actual"> {
    const rows = budgets.map((budget) => {
        let consumedInCents = 0;
        // El consumo usa el periodo propio del presupuesto, no el filtro, para que el porcentaje sea comparable con el límite.
        for (const expense of expenses) {
            if (
                expense.categoryId === budget.categoryId &&
                expense.dateMs >= budget.fromMs &&
                expense.dateMs < budget.toMs
            ) {
                consumedInCents += expense.amountInCents;
            }
        }
        return {
            budgetId: budget.budgetId,
            categoryId: budget.categoryId,
            limitInCents: budget.limitInCents,
            consumedInCents,
            remainingInCents: budget.limitInCents - consumedInCents,
            deviationInCents: consumedInCents - budget.limitInCents,
            usedPercent: percentOf(consumedInCents, budget.limitInCents),
            exceeded: consumedInCents > budget.limitInCents,
        };
    });
    rows.sort(
        (a, b) =>
            b.deviationInCents - a.deviationInCents ||
            compareIds(a.categoryId, b.categoryId) ||
            compareIds(a.budgetId, b.budgetId),
    );

    const budgeted = new Set(rows.map((row) => row.categoryId));
    const unspent = new Map<string, number>();
    for (const expense of expenses) {
        if (expense.dateMs < window.fromMs || expense.dateMs >= window.toMs || budgeted.has(expense.categoryId))
            continue;
        unspent.set(expense.categoryId, (unspent.get(expense.categoryId) ?? 0) + expense.amountInCents);
    }
    const unbudgeted = [...unspent]
        .map(([categoryId, spentInCents]) => ({ categoryId, spentInCents }))
        .sort((a, b) => b.spentInCents - a.spentInCents || compareIds(a.categoryId, b.categoryId));

    let limitInCents = 0;
    let consumedInCents = 0;
    for (const row of rows) {
        limitInCents += row.limitInCents;
        consumedInCents += row.consumedInCents;
    }
    return {
        rows,
        unbudgeted,
        totals: {
            limitInCents,
            consumedInCents,
            deviationInCents: consumedInCents - limitInCents,
            usedPercent: rows.length === 0 ? null : percentOf(consumedInCents, limitInCents),
        },
    };
}
