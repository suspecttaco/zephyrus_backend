import { SettlementStatus } from "../../src/domain/enums.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { HouseholdSummary } from "../../src/domain/repositories/household-projection-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";

const STATUS_ORDER = Object.values(SettlementStatus);
const PENDING = new Set<SettlementStatus>([
    SettlementStatus.CALCULATED_PENDING,
    SettlementStatus.NOTIFIED,
    SettlementStatus.PAID_UNDER_REVIEW,
]);
const PAGE = 100;

interface Bucket {
    count: number;
    total: number;
}

function add<K>(map: Map<K, Bucket>, key: K, amount: number): void {
    const bucket = map.get(key) ?? { count: 0, total: 0 };
    bucket.count += 1;
    bucket.total += amount;
    map.set(key, bucket);
}

function ranked(map: Map<string, Bucket>): { id: string; count: number; total: number }[] {
    return [...map.entries()]
        .map(([id, bucket]) => ({ id, count: bucket.count, total: bucket.total }))
        .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

async function everyPage<T>(fetchPage: (page: number) => Promise<{ items: T[]; total: number }>): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page += 1) {
        const batch = await fetchPage(page);
        all.push(...batch.items);
        if (all.length >= batch.total || batch.items.length === 0) return all;
    }
}

// Calculado solo desde el modelo de escritura (gastos y liquidaciones no eliminados), sin el proyector ni sus ayudas.
export async function oracleSummary(
    repos: { expenseRepository: IExpenseRepository; settlementRepository: ISettlementRepository },
    groupId: string,
    filter: { from?: Date; to?: Date } = {},
): Promise<HouseholdSummary> {
    const expenses = (
        await everyPage((page) => repos.expenseRepository.search({ groupId, page, limit: PAGE, includeDeleted: false }))
    ).filter(
        (expense) =>
            (filter.from === undefined || expense.date.getTime() >= filter.from.getTime()) &&
            (filter.to === undefined || expense.date.getTime() < filter.to.getTime()),
    );
    const settlements = await everyPage((page) =>
        repos.settlementRepository.search({ groupId, page, limit: PAGE, includeDeleted: false }),
    );

    const categories = new Map<string, Bucket>();
    const payers = new Map<string, Bucket>();
    let total = 0;
    for (const expense of expenses) {
        total += expense.amount.amountInCents;
        add(categories, expense.categoryId, expense.amount.amountInCents);
        add(payers, expense.paidBy, expense.amount.amountInCents);
    }
    const perStatus = new Map<SettlementStatus, Bucket>();
    for (const settlement of settlements) add(perStatus, settlement.status, settlement.amount.amountInCents);

    return {
        expenses: {
            count: expenses.length,
            totalInCents: total,
            byCategory: ranked(categories).map((row) => ({
                categoryId: row.id,
                count: row.count,
                totalInCents: row.total,
            })),
            byPayer: ranked(payers).map((row) => ({ userId: row.id, count: row.count, totalInCents: row.total })),
        },
        settlements: {
            pendingCount: STATUS_ORDER.filter((status) => PENDING.has(status)).reduce(
                (sum, status) => sum + (perStatus.get(status)?.count ?? 0),
                0,
            ),
            pendingInCents: STATUS_ORDER.filter((status) => PENDING.has(status)).reduce(
                (sum, status) => sum + (perStatus.get(status)?.total ?? 0),
                0,
            ),
            byStatus: STATUS_ORDER.map((status) => ({
                status,
                count: perStatus.get(status)?.count ?? 0,
                totalInCents: perStatus.get(status)?.total ?? 0,
            })),
        },
    };
}
