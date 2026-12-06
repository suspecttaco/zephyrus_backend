import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { compareIds } from "./shared.js";

export function householdBalance({
    expenses,
    nets,
}: ComputeInput<"reports.household-balance">): ComputeOutput<"reports.household-balance"> {
    let expensesInCents = 0;
    for (const expense of expenses) expensesInCents += expense.amountInCents;
    let totalOwedInCents = 0;
    for (const net of nets) if (net.netInCents > 0) totalOwedInCents += net.netInCents;
    const members = nets
        .map(({ userId, netInCents }) => ({ userId, netInCents }))
        .sort((a, b) => b.netInCents - a.netInCents || compareIds(a.userId, b.userId));
    return { period: { expenseCount: expenses.length, expensesInCents }, members, totalOwedInCents };
}
