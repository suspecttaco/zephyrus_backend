import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ComputeInput, ComputeTaskCatalog, ComputePool } from "../src/application/compute-pool.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";

const inline = new InlineComputePool();
const workers = new WorkerPoolComputePool({
    driver: "workerpool",
    minWorkers: 0,
    maxWorkers: 2,
    queueMax: 20,
    taskTimeoutMs: 60_000,
    shutdownTimeoutMs: 1000,
});
after(async () => {
    await inline.close();
    await workers.close();
});

function users(count: number): string[] {
    return Array.from({ length: count }, () => randomUUID());
}

type AggregationTask = Exclude<keyof ComputeTaskCatalog & `reports.${string}`, `reports.export-${string}`>;

function inputs(size: number): { [N in AggregationTask]: ComputeInput<N> } {
    const people = users(7);
    const categories = users(11);
    const expenses = Array.from({ length: size }, (_, index) => ({
        id: `e${String(index)}`,
        categoryId: categories[index % categories.length],
        paidBy: people[index % people.length],
        amountInCents: 100 + ((index * 37) % 5000),
        dateMs: 1_000_000 + index * 1000,
    }));
    return {
        "reports.household-balance": {
            expenses: expenses.map(({ amountInCents }) => ({ amountInCents })),
            nets: people.map((userId, index) => ({ userId, netInCents: (index - 3) * 1250 })),
        },
        "reports.personal-balance": {
            accounts: [
                {
                    id: "1",
                    name: "Nomina",
                    type: "DEBIT",
                    balanceInCents: 123_456,
                    creditLimitInCents: null,
                    installmentReservedInCents: 0,
                },
                {
                    id: "2",
                    name: "Tarjeta",
                    type: "CREDIT",
                    balanceInCents: 33_333,
                    creditLimitInCents: 150_000,
                    installmentReservedInCents: 0,
                },
                {
                    id: "3",
                    name: "Efectivo",
                    type: "CASH",
                    balanceInCents: 777,
                    creditLimitInCents: null,
                    installmentReservedInCents: 0,
                },
            ],
            installmentDebtInCents: 9000,
        },
        "reports.household-distribution": {
            expenses: expenses.map(({ id, categoryId, paidBy, amountInCents }) => ({
                id,
                categoryId,
                paidBy,
                amountInCents,
            })),
            shares: expenses.flatMap((expense, index) =>
                index % 3 === 0
                    ? []
                    : [{ expenseId: expense.id, userId: people[(index + 1) % people.length], amountInCents: 50 }],
            ),
        },
        "reports.personal-distribution": {
            accounts: [
                { id: "a", name: "Debito" },
                { id: "b", name: "Tarjeta" },
            ],
            movements: expenses.map((expense, index) => ({
                accountId: index % 5 === 0 ? "unknown" : index % 2 === 0 ? "a" : "b",
                category: index % 4 === 0 ? null : ["GROCERIES", "RENT", "TRANSPORT"][index % 3],
                amountInCents: expense.amountInCents,
            })),
        },
        "reports.budget-vs-actual": {
            window: { fromMs: 1_000_000, toMs: 1_000_000 + Math.floor(size / 2) * 1000 },
            budgets: categories.slice(0, 8).map((categoryId, index) => ({
                budgetId: `b${String(index)}`,
                categoryId,
                limitInCents: 50_000 + index * 1000,
                fromMs: 1_000_000,
                toMs: 1_000_000 + size * 1000,
            })),
            expenses: expenses.map(({ categoryId, amountInCents, dateMs }) => ({ categoryId, amountInCents, dateMs })),
        },
        "reports.household-analytics": {
            months: [0, 1, 2, 3].map((index) => ({
                month: `m${String(index)}`,
                fromMs: 1_000_000 + index * Math.ceil((size * 1000) / 4),
                toMs: 1_000_000 + (index + 1) * Math.ceil((size * 1000) / 4),
                complete: index !== 3,
            })),
            memberIds: people,
            expenses: expenses.map(({ id, paidBy, amountInCents, dateMs }) => ({ id, paidBy, amountInCents, dateMs })),
            shares: expenses.flatMap((expense, index) =>
                index % 3 === 0
                    ? []
                    : [{ expenseId: expense.id, userId: people[(index + 1) % people.length], amountInCents: 50 }],
            ),
        },
        "reports.simplified-debts": {
            nets: people.map((userId, index) => ({ userId, netInCents: (index - 3) * 1250 })),
        },
    };
}

async function parity(size: number): Promise<void> {
    const all = inputs(size);
    for (const name of Object.keys(all) as (keyof typeof all)[]) {
        const payload = all[name] as never;
        const viaInline = await (inline as ComputePool).run(name, payload);
        const viaWorker = await (workers as ComputePool).run(name, payload);
        assert.deepEqual(viaWorker, viaInline, name);
    }
}

void test("R5: las siete tareas de reportes dan el mismo resultado con InlineComputePool y WorkerPoolComputePool", async () => {
    await parity(40);
});

void test("R5: la paridad se mantiene con 20 000 gastos", async () => {
    await parity(20_000);
});

void test("R5: las tareas no dependen del orden de entrada ni del hilo que las ejecuta", async () => {
    const all = inputs(500);
    const reversed = {
        ...all["reports.household-distribution"],
        expenses: [...all["reports.household-distribution"].expenses].reverse(),
        shares: [...all["reports.household-distribution"].shares].reverse(),
    };
    assert.deepEqual(
        await workers.run("reports.household-distribution", reversed),
        await inline.run("reports.household-distribution", all["reports.household-distribution"]),
    );
});
