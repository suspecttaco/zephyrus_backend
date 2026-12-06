import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { householdDistribution } from "./household-distribution.js";
import { compareIds, percentOf, roundHalfUp, roundTo2 } from "./shared.js";
import { linearTrend, medianOf, nearestRankPercentile } from "./statistics.js";

type Input = ComputeInput<"reports.household-analytics">;
type Output = ComputeOutput<"reports.household-analytics">;

// Último mes cuyo inicio es <= dateMs; -1 si el gasto cae fuera de todos los meses.
function monthIndexOf(months: Input["months"], dateMs: number): number {
    let low = 0;
    let high = months.length - 1;
    let found = -1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (months[middle].fromMs <= dateMs) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return found >= 0 && dateMs < months[found].toMs ? found : -1;
}

export function householdAnalytics({ months, memberIds, expenses, shares }: Input): Output {
    const expensesByMonth: Input["expenses"][number][][] = months.map(() => []);
    const monthOfExpense = new Map<string, number>();
    const amounts: number[] = [];
    for (const expense of expenses) {
        const index = monthIndexOf(months, expense.dateMs);
        if (index < 0) continue;
        expensesByMonth[index].push(expense);
        monthOfExpense.set(expense.id, index);
        amounts.push(expense.amountInCents);
    }
    const sharesByMonth: Input["shares"][number][][] = months.map(() => []);
    for (const share of shares) {
        const index = monthOfExpense.get(share.expenseId);
        if (index !== undefined) sharesByMonth[index].push(share);
    }

    const people = new Map<string, { expenseCount: number; paid: number[]; owed: number[] }>();
    const personFor = (userId: string) => {
        let person = people.get(userId);
        if (!person) {
            person = {
                expenseCount: 0,
                paid: months.map(() => 0),
                owed: months.map(() => 0),
            };
            people.set(userId, person);
        }
        return person;
    };
    for (const memberId of memberIds) personFor(memberId);

    const series: Output["series"] = [];
    months.forEach((month, index) => {
        // La definición de pagado y debido es la de distribucion-gastos: se reutiliza, no se copia.
        const distribution = householdDistribution({
            expenses: expensesByMonth[index].map(({ id, paidBy, amountInCents }) => ({
                id,
                categoryId: "",
                paidBy,
                amountInCents,
            })),
            shares: sharesByMonth[index],
        });
        for (const row of distribution.byPerson) {
            const person = personFor(row.userId);
            person.paid[index] = row.paidInCents;
            person.owed[index] = row.owedInCents;
        }
        for (const expense of expensesByMonth[index]) personFor(expense.paidBy).expenseCount += 1;
        const previous = index > 0 ? series[index - 1] : undefined;
        series.push({
            month: month.month,
            fromMs: month.fromMs,
            toMs: month.toMs,
            complete: month.complete,
            expenseCount: distribution.expenseCount,
            totalInCents: distribution.totalInCents,
            averageExpenseInCents:
                distribution.expenseCount === 0
                    ? 0
                    : roundHalfUp(distribution.totalInCents / distribution.expenseCount),
            changePercent:
                !previous || previous.totalInCents === 0
                    ? null
                    : roundTo2(((distribution.totalInCents - previous.totalInCents) * 100) / previous.totalInCents),
        });
    });

    let expenseCount = 0;
    let totalInCents = 0;
    for (const row of series) {
        expenseCount += row.expenseCount;
        totalInCents += row.totalInCents;
    }
    const completeRows = series.filter((row) => row.complete);
    const monthsCounted = completeRows.length;
    const completeTotals = completeRows.map((row) => row.totalInCents);
    const sortedTotals = [...completeTotals].sort((a, b) => a - b);
    let highest: (typeof completeRows)[number] | null = null;
    let lowest: (typeof completeRows)[number] | null = null;
    for (const row of completeRows) {
        if (!highest || row.totalInCents > highest.totalInCents) highest = row;
        if (!lowest || row.totalInCents < lowest.totalInCents) lowest = row;
    }
    amounts.sort((a, b) => a - b);

    const members = [...people]
        .map(([userId, person]) => {
            const paidInCents = sum(person.paid);
            const owedInCents = sum(person.owed);
            let paidInCompleteMonths = 0;
            months.forEach((month, index) => {
                if (month.complete) paidInCompleteMonths += person.paid[index];
            });
            return {
                userId,
                paidInCents,
                owedInCents,
                balanceInCents: paidInCents - owedInCents,
                paidPercent: percentOf(paidInCents, totalInCents),
                owedPercent: percentOf(owedInCents, totalInCents),
                expenseCount: person.expenseCount,
                averageMonthlyPaidInCents:
                    monthsCounted === 0 ? null : roundHalfUp(paidInCompleteMonths / monthsCounted),
                paidByMonthInCents: person.paid,
                owedByMonthInCents: person.owed,
            };
        })
        .sort((a, b) => b.paidInCents - a.paidInCents || compareIds(a.userId, b.userId));

    return {
        series,
        summary: {
            expenseCount,
            totalInCents,
            monthsCounted,
            averageMonthlyInCents: monthsCounted === 0 ? null : roundHalfUp(sum(completeTotals) / monthsCounted),
            medianMonthlyInCents: monthsCounted === 0 ? null : medianOf(sortedTotals),
            highestMonth: highest && { month: highest.month, totalInCents: highest.totalInCents },
            lowestMonth: lowest && { month: lowest.month, totalInCents: lowest.totalInCents },
            expense:
                amounts.length === 0
                    ? { averageInCents: 0, p50InCents: 0, p90InCents: 0, maxInCents: 0 }
                    : {
                          averageInCents: roundHalfUp(totalInCents / amounts.length),
                          p50InCents: nearestRankPercentile(amounts, 50),
                          p90InCents: nearestRankPercentile(amounts, 90),
                          maxInCents: amounts[amounts.length - 1],
                      },
        },
        trend: linearTrend(completeTotals),
        members,
    };
}

function sum(values: readonly number[]): number {
    let total = 0;
    for (const value of values) total += value;
    return total;
}
