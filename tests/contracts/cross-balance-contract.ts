import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { DeleteExpense } from "../../src/application/use-cases/expenses/delete-expense.js";
import { UpdateExpense } from "../../src/application/use-cases/expenses/update-expense.js";
import { pairOf, type CrossBalanceDelta } from "../../src/domain/cross-balance-deltas.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { categoryResolver } from "../support/category-resolver.js";

const cents = (value: number): Money => Money.fromCents(value);
const ADMIN: AuthenticatedContext = { ownerUserId: DEMO_USER_ID, role: UserRole.SYSTEM_ADMIN };

async function amounts(repos: ContractRepositories, groupId = DEMO_GROUP_ID): Promise<[string, string, number][]> {
    const rows = await repos.crossBalanceRepository.findByGroup(groupId);
    return rows
        .map((row): [string, string, number] => [row.userAId, row.userBId, row.amount.amountInCents])
        .sort((left, right) => `${left[0]}${left[1]}`.localeCompare(`${right[0]}${right[1]}`));
}

function intercept<T extends object>(target: T, name: keyof T, replacement: (...args: never[]) => unknown): T {
    return new Proxy(target, {
        get(inner, property) {
            if (property === name) return replacement;
            const value: unknown = Reflect.get(inner, property, inner);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(inner) : value;
        },
    });
}

export function defineCrossBalanceRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`cross balance repository contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }
        const [low, high] = [DEMO_USER_ID, OTHER_USER_ID];

        void test("R2: aplicar un delta sobre una fila inexistente la crea", () =>
            withBackend(async (repos) => {
                await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(low, high, cents(100))]);
                assert.deepEqual(await amounts(repos), [[low, high, 100]]);
            }));

        void test("R2: aplicar sobre una fila existente suma con signo", () =>
            withBackend(async (repos) => {
                const { crossBalanceRepository } = repos;
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(low, high, cents(100))]);
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(low, high, cents(50))]);
                assert.deepEqual(await amounts(repos), [[low, high, 150]]);
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(high, low, cents(400))]);
                assert.deepEqual(await amounts(repos), [[low, high, -250]]);
            }));

        void test("R2: un delta que lleva a 0 conserva la fila con 0", () =>
            withBackend(async (repos) => {
                const { crossBalanceRepository } = repos;
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(low, high, cents(100))]);
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(high, low, cents(100))]);
                assert.deepEqual(await amounts(repos), [[low, high, 0]]);
                const [row] = await crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
                assert.equal(row.isSettled(), true);
            }));

        void test("R2: findByGroup aísla por grupo", () =>
            withBackend(async (repos) => {
                const other = Group.create({ id: randomUUID(), name: "Otro", createdBy: DEMO_USER_ID });
                await repos.groupRepository.save(other);
                await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(low, high, cents(100))]);
                await repos.crossBalanceRepository.applyDeltas(other.id, [pairOf(high, low, cents(7))]);
                assert.deepEqual(await amounts(repos), [[low, high, 100]]);
                assert.deepEqual(await amounts(repos, other.id), [[low, high, -7]]);
                assert.deepEqual(await repos.crossBalanceRepository.findByGroup(randomUUID()), []);
            }));

        void test("R2: una lista vacía de deltas no escribe", () =>
            withBackend(async (repos) => {
                await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, []);
                assert.deepEqual(await amounts(repos), []);
            }));

        void test("R2/R11: varios pares en una llamada se aplican todos", () =>
            withBackend(async (repos) => {
                const third = "33333333-3333-4333-8333-333333333333";
                await repos.userRepository.save(
                    User.create({
                        id: third,
                        email: "third@example.test",
                        passwordHash: "x",
                        name: "Tercero",
                    }),
                );
                await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
                    pairOf(third, high, cents(5)),
                    pairOf(high, low, cents(9)),
                ]);
                assert.deepEqual(await amounts(repos), [
                    [low, high, -9],
                    [high, third, -5],
                ]);
            }));

        void test("R3: findPairsForUpdate devuelve solo los pares existentes en orden ascendente y no crea filas", () =>
            withBackend(async (repos) => {
                const third = "33333333-3333-4333-8333-333333333333";
                await repos.userRepository.save(
                    User.create({ id: third, email: "third@example.test", passwordHash: "x", name: "Tercero" }),
                );
                const { crossBalanceRepository } = repos;
                await crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
                    pairOf(third, high, cents(5)),
                    pairOf(high, low, cents(9)),
                ]);
                const found = await crossBalanceRepository.findPairsForUpdate(DEMO_GROUP_ID, [
                    { userAId: high, userBId: third },
                    { userAId: low, userBId: third },
                    { userAId: low, userBId: high },
                ]);
                assert.deepEqual(
                    found.map((row) => [row.userAId, row.userBId, row.amount.amountInCents]),
                    [
                        [low, high, -9],
                        [high, third, -5],
                    ],
                );
                assert.equal((await crossBalanceRepository.findByGroup(DEMO_GROUP_ID)).length, 2);
            }));

        void test("R3: findPairsForUpdate con lista vacia devuelve []", () =>
            withBackend(async (repos) => {
                assert.deepEqual(await repos.crossBalanceRepository.findPairsForUpdate(DEMO_GROUP_ID, []), []);
            }));

        void test("R3: lockGroup no falla con un grupo inexistente y se puede repetir dentro de la transaccion", () =>
            withBackend(async (repos) => {
                await repos.crossBalanceRepository.lockGroup(randomUUID());
                await repos.unitOfWork.run(async () => {
                    await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
                    await repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID);
                });
            }));
    });
}

export function defineCrossBalanceRollbackScenarios(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`cross balance rollback: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const split = (first: number, second: number) => [
            { userId: DEMO_USER_ID, amountInCents: first },
            { userId: OTHER_USER_ID, amountInCents: second },
        ];
        const expenseInput = () => ({
            groupId: DEMO_GROUP_ID,
            paidBy: DEMO_USER_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            amountInCents: 1000,
            description: "Cena",
            split: split(400, 600),
        });
        const access = (repos: ContractRepositories) => ({
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
            expenses: repos.expenseRepository,
        });
        const creator = (repos: ContractRepositories, overrides: Partial<ContractRepositories> = {}) => {
            const merged = { ...repos, ...overrides };
            return new CreateExpense(
                merged.expenseRepository,
                merged.expenseParticipationRepository,
                new CrossBalanceLedger(merged.crossBalanceRepository),
                merged.unitOfWork,
            );
        };
        const failSecondParticipation = (repos: ContractRepositories) => {
            let saves = 0;
            return intercept(repos.expenseParticipationRepository, "save", async (participation: never) => {
                saves += 1;
                if (saves === 2) throw new Error("segunda participacion");
                await repos.expenseParticipationRepository.save(participation);
            });
        };
        const failAfterApply = (repos: ContractRepositories) =>
            intercept(
                repos.crossBalanceRepository,
                "applyDeltas",
                async (groupId: string, deltas: CrossBalanceDelta[]) => {
                    await repos.crossBalanceRepository.applyDeltas(groupId, deltas);
                    throw new Error("fallo tras aplicar saldos");
                },
            );

        async function assertNothingStored(repos: ContractRepositories): Promise<void> {
            assert.equal((await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total, 0);
            assert.equal(
                (await repos.expenseParticipationRepository.list({ page: 1, limit: 10, includeDeleted: true })).total,
                0,
            );
            assert.deepEqual(await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID), []);
        }

        async function seeded(repos: ContractRepositories) {
            const { expense } = await creator(repos).execute(expenseInput());
            assert.deepEqual(await amounts(repos), [[DEMO_USER_ID, OTHER_USER_ID, -600]]);
            return expense;
        }

        async function assertSeededIntact(repos: ContractRepositories, expenseId: string): Promise<void> {
            assert.deepEqual(await amounts(repos), [[DEMO_USER_ID, OTHER_USER_ID, -600]]);
            const shares = await repos.expenseParticipationRepository.findByExpense(expenseId);
            assert.deepEqual(shares.map((share) => share.amount.amountInCents).sort(), [400, 600]);
            assert.equal((await repos.expenseRepository.findById(expenseId))?.isDeleted(), false);
        }

        void test("R6: crear con fallo en la segunda participacion no deja gasto, participaciones ni saldos", () =>
            withBackend(async (repos) => {
                const useCase = creator(repos, { expenseParticipationRepository: failSecondParticipation(repos) });
                await assert.rejects(useCase.execute(expenseInput()), /segunda participacion/);
                await assertNothingStored(repos);
            }));

        void test("R6: crear con fallo tras aplicar los saldos revierte gasto, participaciones y saldos", () =>
            withBackend(async (repos) => {
                const useCase = creator(repos, { crossBalanceRepository: failAfterApply(repos) });
                await assert.rejects(useCase.execute(expenseInput()), /fallo tras aplicar saldos/);
                await assertNothingStored(repos);
            }));

        function editor(repos: ContractRepositories, overrides: Partial<ContractRepositories> = {}) {
            const merged = { ...repos, ...overrides };
            return new UpdateExpense(
                access(repos),
                categoryResolver(repos),
                merged.expenseParticipationRepository,
                new CrossBalanceLedger(merged.crossBalanceRepository),
                repos.unitOfWork,
            );
        }

        void test("R6: editar el reparto con fallo en la segunda participacion deja reparto y saldos previos", () =>
            withBackend(async (repos) => {
                const expense = await seeded(repos);
                const useCase = editor(repos, { expenseParticipationRepository: failSecondParticipation(repos) });
                await assert.rejects(
                    useCase.execute({ context: ADMIN, expenseId: expense.id, changes: { split: split(900, 100) } }),
                    /segunda participacion/,
                );
                await assertSeededIntact(repos, expense.id);
            }));

        void test("R6: editar el reparto con fallo tras aplicar los saldos deja reparto y saldos previos", () =>
            withBackend(async (repos) => {
                const expense = await seeded(repos);
                const useCase = editor(repos, { crossBalanceRepository: failAfterApply(repos) });
                await assert.rejects(
                    useCase.execute({ context: ADMIN, expenseId: expense.id, changes: { split: split(900, 100) } }),
                    /fallo tras aplicar saldos/,
                );
                await assertSeededIntact(repos, expense.id);
            }));

        void test("R6: borrar con fallo tras aplicar los saldos deja el gasto vivo y los saldos previos", () =>
            withBackend(async (repos) => {
                const expense = await seeded(repos);
                const useCase = new DeleteExpense(
                    access(repos),
                    repos.expenseParticipationRepository,
                    new CrossBalanceLedger(failAfterApply(repos)),
                    repos.unitOfWork,
                );
                await assert.rejects(
                    useCase.execute({ context: ADMIN, expenseId: expense.id }),
                    /fallo tras aplicar saldos/,
                );
                await assertSeededIntact(repos, expense.id);
            }));

        void test("R6: borrar con fallo al borrar las participaciones deja el gasto vivo y los saldos previos", () =>
            withBackend(async (repos) => {
                const expense = await seeded(repos);
                const failing = intercept(repos.expenseParticipationRepository, "softDeleteByExpense", () =>
                    Promise.reject(new Error("fallo al borrar participaciones")),
                );
                const useCase = new DeleteExpense(
                    access(repos),
                    failing,
                    new CrossBalanceLedger(repos.crossBalanceRepository),
                    repos.unitOfWork,
                );
                await assert.rejects(
                    useCase.execute({ context: ADMIN, expenseId: expense.id }),
                    /fallo al borrar participaciones/,
                );
                await assertSeededIntact(repos, expense.id);
            }));
    });
}
