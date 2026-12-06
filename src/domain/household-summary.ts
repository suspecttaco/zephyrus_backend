import { SettlementStatus } from "./enums.js";
import type { HouseholdSummary } from "./repositories/household-projection-repository.js";

const PENDING: readonly SettlementStatus[] = [
    SettlementStatus.CALCULATED_PENDING,
    SettlementStatus.NOTIFIED,
    SettlementStatus.PAID_UNDER_REVIEW,
];

export function isPendingStatus(status: SettlementStatus): boolean {
    return PENDING.includes(status);
}

export interface ExpenseAggregates {
    count: number;
    totalInCents: number;
    byCategory: { categoryId: string; count: number; totalInCents: number }[];
    byPayer: { userId: string; count: number; totalInCents: number }[];
}

export interface StatusAggregate {
    status: SettlementStatus;
    count: number;
    totalInCents: number;
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Orden común a todos los adaptadores: total descendente y, a igualdad, id ascendente.
export function assembleSummary(expenses: ExpenseAggregates, statuses: readonly StatusAggregate[]): HouseholdSummary {
    const byStatus = Object.values(SettlementStatus).map((status) => {
        const found = statuses.find((entry) => entry.status === status);
        return { status, count: found?.count ?? 0, totalInCents: found?.totalInCents ?? 0 };
    });
    const pending = byStatus.filter((entry) => isPendingStatus(entry.status));
    return {
        expenses: {
            count: expenses.count,
            totalInCents: expenses.totalInCents,
            byCategory: [...expenses.byCategory].sort(
                (a, b) => b.totalInCents - a.totalInCents || compareText(a.categoryId, b.categoryId),
            ),
            byPayer: [...expenses.byPayer].sort(
                (a, b) => b.totalInCents - a.totalInCents || compareText(a.userId, b.userId),
            ),
        },
        settlements: {
            pendingCount: pending.reduce((sum, entry) => sum + entry.count, 0),
            pendingInCents: pending.reduce((sum, entry) => sum + entry.totalInCents, 0),
            byStatus,
        },
    };
}

export function aggregateRows(
    expenses: readonly { categoryId: string; paidBy: string; amountInCents: number }[],
    settlements: readonly { status: SettlementStatus; amountInCents: number }[],
): HouseholdSummary {
    const byCategory = new Map<string, { count: number; totalInCents: number }>();
    const byPayer = new Map<string, { count: number; totalInCents: number }>();
    const bump = (map: Map<string, { count: number; totalInCents: number }>, id: string, amount: number): void => {
        const bucket = map.get(id) ?? { count: 0, totalInCents: 0 };
        bucket.count += 1;
        bucket.totalInCents += amount;
        map.set(id, bucket);
    };
    let total = 0;
    for (const expense of expenses) {
        total += expense.amountInCents;
        bump(byCategory, expense.categoryId, expense.amountInCents);
        bump(byPayer, expense.paidBy, expense.amountInCents);
    }
    const statuses = new Map<SettlementStatus, { count: number; totalInCents: number }>();
    for (const settlement of settlements) {
        const bucket = statuses.get(settlement.status) ?? { count: 0, totalInCents: 0 };
        bucket.count += 1;
        bucket.totalInCents += settlement.amountInCents;
        statuses.set(settlement.status, bucket);
    }
    return assembleSummary(
        {
            count: expenses.length,
            totalInCents: total,
            byCategory: [...byCategory].map(([categoryId, bucket]) => ({ categoryId, ...bucket })),
            byPayer: [...byPayer].map(([userId, bucket]) => ({ userId, ...bucket })),
        },
        [...statuses].map(([status, bucket]) => ({ status, ...bucket })),
    );
}
