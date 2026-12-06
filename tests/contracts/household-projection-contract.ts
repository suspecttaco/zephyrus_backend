import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../../src/domain/enums.js";
import type {
    ProjectedExpense,
    ProjectedSettlement,
} from "../../src/domain/repositories/household-projection-repository.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

export const uid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const GROUP = uid(1);
export const OTHER_GROUP = uid(2);

export function expense(overrides: Partial<ProjectedExpense> & { id: string }): ProjectedExpense {
    return {
        groupId: GROUP,
        categoryId: uid(100),
        paidBy: uid(200),
        amountInCents: 1000,
        date: new Date("2026-11-10T12:00:00.000Z"),
        deleted: false,
        ...overrides,
    };
}

export function settlement(overrides: Partial<ProjectedSettlement> & { id: string }): ProjectedSettlement {
    return {
        groupId: GROUP,
        fromUserId: uid(200),
        toUserId: uid(201),
        amountInCents: 500,
        status: SettlementStatus.CALCULATED_PENDING,
        deleted: false,
        ...overrides,
    };
}

const ALL_STATUSES = Object.values(SettlementStatus);

export function defineHouseholdProjectionContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`household projection contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R1: un hogar sin filas resume ceros y los cinco estados en el orden del enum", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                const summary = await projection.summarize(GROUP, {});
                assert.deepEqual(summary.expenses, { count: 0, totalInCents: 0, byCategory: [], byPayer: [] });
                assert.equal(summary.settlements.pendingCount, 0);
                assert.equal(summary.settlements.pendingInCents, 0);
                assert.deepEqual(
                    summary.settlements.byStatus,
                    ALL_STATUSES.map((status) => ({ status, count: 0, totalInCents: 0 })),
                );
            }));

        void test("R1: suma gastos por total, categoria y pagador solo del hogar pedido", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 300 }), 1);
                await projection.upsertExpense(
                    expense({ id: uid(11), amountInCents: 700, categoryId: uid(101), paidBy: uid(201) }),
                    2,
                );
                await projection.upsertExpense(expense({ id: uid(12), amountInCents: 50, categoryId: uid(100) }), 3);
                await projection.upsertExpense(expense({ id: uid(13), groupId: OTHER_GROUP, amountInCents: 9999 }), 4);
                const { expenses } = await projection.summarize(GROUP, {});
                assert.equal(expenses.count, 3);
                assert.equal(expenses.totalInCents, 1050);
                assert.deepEqual(expenses.byCategory, [
                    { categoryId: uid(101), count: 1, totalInCents: 700 },
                    { categoryId: uid(100), count: 2, totalInCents: 350 },
                ]);
                assert.deepEqual(expenses.byPayer, [
                    { userId: uid(201), count: 1, totalInCents: 700 },
                    { userId: uid(200), count: 2, totalInCents: 350 },
                ]);
                const other = await projection.summarize(OTHER_GROUP, {});
                assert.equal(other.expenses.totalInCents, 9999);
            }));

        void test("R10: byCategory y byPayer ordenan por total descendente y, a igualdad, por id ascendente", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                await projection.upsertExpense(expense({ id: uid(10), categoryId: uid(103), paidBy: uid(203) }), 1);
                await projection.upsertExpense(expense({ id: uid(11), categoryId: uid(101), paidBy: uid(201) }), 2);
                await projection.upsertExpense(expense({ id: uid(12), categoryId: uid(102), paidBy: uid(202) }), 3);
                await projection.upsertExpense(
                    expense({ id: uid(13), categoryId: uid(104), paidBy: uid(204), amountInCents: 5000 }),
                    4,
                );
                const { expenses } = await projection.summarize(GROUP, {});
                assert.deepEqual(
                    expenses.byCategory.map((bucket) => bucket.categoryId),
                    [uid(104), uid(101), uid(102), uid(103)],
                );
                assert.deepEqual(
                    expenses.byPayer.map((bucket) => bucket.userId),
                    [uid(204), uid(201), uid(202), uid(203)],
                );
            }));

        void test("R3: un evento con sequence menor o igual a la ultima_seq de la fila no la modifica", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 300 }), 5);
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 111 }), 4);
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 222 }), 5);
                assert.equal((await projection.summarize(GROUP, {})).expenses.totalInCents, 300);
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 400 }), 6);
                assert.equal((await projection.summarize(GROUP, {})).expenses.totalInCents, 400);
            }));

        void test("R3: una fila eliminada no resucita con un evento mas viejo y los eliminados no cuentan", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                await projection.upsertExpense(expense({ id: uid(10) }), 1);
                await projection.upsertExpense(expense({ id: uid(10), deleted: true }), 3);
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 5 }), 2);
                const { expenses } = await projection.summarize(GROUP, {});
                assert.equal(expenses.count, 0);
                assert.equal(expenses.totalInCents, 0);
                await projection.upsertSettlement(settlement({ id: uid(20) }), 1);
                await projection.upsertSettlement(settlement({ id: uid(20), deleted: true }), 3);
                await projection.upsertSettlement(settlement({ id: uid(20), status: SettlementStatus.NOTIFIED }), 2);
                const after = await projection.summarize(GROUP, {});
                assert.equal(after.settlements.pendingCount, 0);
            }));

        void test("R1: las liquidaciones se cuentan por estado y las pendientes excluyen verificadas y canceladas", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                const rows: [number, SettlementStatus, number][] = [
                    [20, SettlementStatus.CALCULATED_PENDING, 100],
                    [21, SettlementStatus.NOTIFIED, 200],
                    [22, SettlementStatus.PAID_UNDER_REVIEW, 400],
                    [23, SettlementStatus.VERIFIED_SETTLED, 800],
                    [24, SettlementStatus.CANCELLED, 1600],
                    [25, SettlementStatus.NOTIFIED, 50],
                ];
                let sequence = 0;
                for (const [n, status, amountInCents] of rows) {
                    sequence += 1;
                    await projection.upsertSettlement(settlement({ id: uid(n), status, amountInCents }), sequence);
                }
                await projection.upsertSettlement(settlement({ id: uid(26), groupId: OTHER_GROUP }), 99);
                const { settlements } = await projection.summarize(GROUP, {});
                assert.equal(settlements.pendingCount, 4);
                assert.equal(settlements.pendingInCents, 750);
                assert.deepEqual(settlements.byStatus, [
                    { status: SettlementStatus.CALCULATED_PENDING, count: 1, totalInCents: 100 },
                    { status: SettlementStatus.NOTIFIED, count: 2, totalInCents: 250 },
                    { status: SettlementStatus.PAID_UNDER_REVIEW, count: 1, totalInCents: 400 },
                    { status: SettlementStatus.VERIFIED_SETTLED, count: 1, totalInCents: 800 },
                    { status: SettlementStatus.CANCELLED, count: 1, totalInCents: 1600 },
                ]);
            }));

        void test("R11: from es inclusivo, to exclusivo, solo acotan gastos y no las liquidaciones", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                const day = (d: number) => new Date(Date.UTC(2026, 10, d));
                await projection.upsertExpense(expense({ id: uid(10), date: day(1), amountInCents: 1 }), 1);
                await projection.upsertExpense(expense({ id: uid(11), date: day(5), amountInCents: 10 }), 2);
                await projection.upsertExpense(expense({ id: uid(12), date: day(9), amountInCents: 100 }), 3);
                await projection.upsertSettlement(settlement({ id: uid(20) }), 4);
                const total = async (filter: { from?: Date; to?: Date }) =>
                    (await projection.summarize(GROUP, filter)).expenses.totalInCents;
                assert.equal(await total({ from: day(5) }), 110);
                assert.equal(await total({ to: day(9) }), 11);
                assert.equal(await total({ from: day(5), to: day(9) }), 10);
                assert.equal(await total({ from: day(10) }), 0);
                const filtered = await projection.summarize(GROUP, { from: day(10) });
                assert.equal(filtered.settlements.pendingCount, 1);
            }));

        void test("R3: el checkpoint empieza en 0, solo avanza y lockCheckpoint devuelve el valor vigente", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                assert.equal(await projection.checkpoint(), 0);
                assert.equal(await projection.lockCheckpoint(), 0);
                await projection.advanceCheckpoint(7);
                assert.equal(await projection.checkpoint(), 7);
                await projection.advanceCheckpoint(3);
                await projection.advanceCheckpoint(7);
                assert.equal(await projection.checkpoint(), 7);
                assert.equal(await projection.lockCheckpoint(), 7);
                await projection.advanceCheckpoint(8);
                assert.equal(await projection.checkpoint(), 8);
            }));

        void test("R7: reset borra filas y deja el checkpoint en 0", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                await projection.upsertExpense(expense({ id: uid(10) }), 1);
                await projection.upsertSettlement(settlement({ id: uid(20) }), 2);
                await projection.advanceCheckpoint(2);
                await projection.reset();
                assert.equal(await projection.checkpoint(), 0);
                const summary = await projection.summarize(GROUP, {});
                assert.equal(summary.expenses.count, 0);
                assert.equal(summary.settlements.pendingCount, 0);
                await projection.upsertExpense(expense({ id: uid(10), amountInCents: 9 }), 1);
                assert.equal((await projection.summarize(GROUP, {})).expenses.totalInCents, 9);
            }));

        void test("R13: un lote que falla revierte filas y checkpoint y uno que confirma los conserva", () =>
            withRepos(async ({ householdProjectionRepository: projection, unitOfWork }) => {
                await unitOfWork.run(async () => {
                    await projection.upsertExpense(expense({ id: uid(10), amountInCents: 10 }), 1);
                    await projection.advanceCheckpoint(1);
                });
                await assert.rejects(
                    () =>
                        unitOfWork.run(async () => {
                            await projection.lockCheckpoint();
                            await projection.upsertExpense(expense({ id: uid(11), amountInCents: 20 }), 2);
                            await projection.upsertSettlement(settlement({ id: uid(20) }), 3);
                            await projection.advanceCheckpoint(3);
                            throw new Error("falla");
                        }),
                    /falla/,
                );
                assert.equal(await projection.checkpoint(), 1);
                const summary = await projection.summarize(GROUP, {});
                assert.equal(summary.expenses.count, 1);
                assert.equal(summary.expenses.totalInCents, 10);
                assert.equal(summary.settlements.pendingCount, 0);
            }));

        void test("R1: un id de hogar mal formado resume ceros sin lanzar", () =>
            withRepos(async ({ householdProjectionRepository: projection }) => {
                const summary = await projection.summarize("not-a-uuid", {});
                assert.equal(summary.expenses.count, 0);
                assert.equal(summary.settlements.byStatus.length, 5);
            }));
    });
}
