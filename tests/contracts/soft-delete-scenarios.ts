import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { User } from "../../src/domain/entities/user.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { testFolio } from "../support/folio.js";

function newExpense(): Expense {
    return Expense.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Gasto",
        amountInCents: 1_000,
    });
}

function newParticipation(expenseId: string, userId = OTHER_USER_ID): ExpenseParticipation {
    return ExpenseParticipation.create({ id: randomUUID(), expenseId, userId, amountInCents: 500 });
}

function newSettlement(): SettlementPayment {
    return SettlementPayment.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        fromUserId: OTHER_USER_ID,
        toUserId: DEMO_USER_ID,
        amountInCents: 300,
    });
}

export function defineSoftDeleteScenarios(label: string, createBackend: () => Promise<ContractBackend>): void {
    async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
        const backend = await createBackend();
        try {
            await body(backend.repos);
        } finally {
            await backend.dispose();
        }
    }

    void test(`${label}: dos borrados lógicos en paralelo de la misma fila devuelven exactamente un true`, () =>
        withBackend(async (repos) => {
            const group = Group.create({ id: randomUUID(), name: "Paralelo", createdBy: DEMO_USER_ID });
            const expense = newExpense();
            await repos.groupRepository.save(group);
            await repos.expenseRepository.save(expense);
            const share = newParticipation(expense.id);
            await repos.expenseParticipationRepository.save(share);
            const settlement = newSettlement();
            await repos.settlementRepository.save(settlement);

            const race = async (run: () => Promise<boolean>): Promise<boolean[]> => {
                const results = await Promise.all([run(), run()]);
                return results.sort();
            };
            const at = new Date();
            assert.deepEqual(await race(() => repos.groupRepository.softDelete(group.id, at)), [false, true]);
            assert.deepEqual(await race(() => repos.expenseRepository.softDelete(expense.id, at)), [false, true]);
            assert.deepEqual(await race(() => repos.expenseParticipationRepository.softDelete(share.id, at)), [
                false,
                true,
            ]);
            assert.deepEqual(await race(() => repos.settlementRepository.softDelete(settlement.id, at)), [false, true]);
        }));

    void test(`${label}: un save concurrente con el borrado lógico no lo deshace`, () =>
        withBackend(async (repos) => {
            for (let attempt = 0; attempt < 10; attempt += 1) {
                const expense = newExpense();
                await repos.expenseRepository.save(expense);
                const edited = expense.with({ notes: `edición ${String(attempt)}` });
                const operations = [
                    () => repos.expenseRepository.softDelete(expense.id, new Date()),
                    () => repos.expenseRepository.save(edited),
                ];
                if (attempt % 2 === 1) operations.reverse();
                await Promise.all(operations.map((operation) => operation()));
                assert.equal(await repos.expenseRepository.findById(expense.id), null, `intento ${String(attempt)}`);
                const hidden = await repos.expenseRepository.findById(expense.id, { includeDeleted: true });
                assert.ok(hidden?.isDeleted());
            }
        }));

    void test(`${label}: borrar un gasto y sus participaciones en una unidad de trabajo es atómico`, () =>
        withBackend(async (repos) => {
            const expense = newExpense();
            await repos.expenseRepository.save(expense);
            const first = newParticipation(expense.id, DEMO_USER_ID);
            const second = newParticipation(expense.id, OTHER_USER_ID);
            await repos.expenseParticipationRepository.save(first);
            await repos.expenseParticipationRepository.save(second);

            const at = new Date();
            const marked = await repos.unitOfWork.run(async () => {
                const count = await repos.expenseParticipationRepository.softDeleteByExpense(expense.id, at);
                assert.equal(await repos.expenseRepository.softDelete(expense.id, at), true);
                return count;
            });
            assert.equal(marked, 2);
            assert.equal(await repos.expenseRepository.findById(expense.id), null);
            assert.deepEqual(await repos.expenseParticipationRepository.findByExpense(expense.id), []);
        }));

    void test(`${label}: si algo falla tras marcar las participaciones, el gasto y las participaciones siguen activos`, () =>
        withBackend(async (repos) => {
            const expense = newExpense();
            await repos.expenseRepository.save(expense);
            await repos.expenseParticipationRepository.save(newParticipation(expense.id, DEMO_USER_ID));
            await repos.expenseParticipationRepository.save(newParticipation(expense.id, OTHER_USER_ID));

            const failure = new Error("fallo posterior");
            await assert.rejects(
                repos.unitOfWork.run(async () => {
                    await repos.expenseParticipationRepository.softDeleteByExpense(expense.id, new Date());
                    await repos.expenseRepository.softDelete(expense.id, new Date());
                    throw failure;
                }),
                (thrown) => thrown === failure,
            );
            assert.ok(await repos.expenseRepository.findById(expense.id));
            assert.equal((await repos.expenseParticipationRepository.findByExpense(expense.id)).length, 2);
            assert.equal(
                (await repos.expenseParticipationRepository.list({ page: 1, limit: 10, includeDeleted: true })).total,
                2,
            );
        }));

    void test(`${label}: includeDeleted devuelve las cuatro entidades eliminadas con su marca y sin él no aparecen`, () =>
        withBackend(async (repos) => {
            const group = Group.create({ id: randomUUID(), name: "Borrable", createdBy: DEMO_USER_ID });
            const expense = newExpense();
            const settlement = newSettlement();
            await repos.groupRepository.save(group);
            await repos.expenseRepository.save(expense);
            const share = newParticipation(expense.id);
            await repos.expenseParticipationRepository.save(share);
            await repos.settlementRepository.save(settlement);
            const at = new Date();
            await repos.groupRepository.softDelete(group.id, at);
            await repos.expenseParticipationRepository.softDelete(share.id, at);
            await repos.expenseRepository.softDelete(expense.id, at);
            await repos.settlementRepository.softDelete(settlement.id, at);

            const withDeleted = { includeDeleted: true };
            assert.equal(await repos.groupRepository.findById(group.id), null);
            assert.equal(await repos.expenseRepository.findById(expense.id), null);
            assert.equal(await repos.expenseParticipationRepository.findById(share.id), null);
            assert.equal(await repos.settlementRepository.findById(settlement.id), null);
            for (const found of [
                await repos.groupRepository.findById(group.id, withDeleted),
                await repos.expenseRepository.findById(expense.id, withDeleted),
                await repos.expenseParticipationRepository.findById(share.id, withDeleted),
                await repos.settlementRepository.findById(settlement.id, withDeleted),
            ]) {
                assert.equal(found?.deletedAt?.getTime(), at.getTime());
            }
        }));

    void test(`${label}: el borrado físico de un usuario es idempotente`, () =>
        withBackend(async ({ userRepository }) => {
            const user = User.create({ id: randomUUID(), email: "fisico@example.test", passwordHash: "x", name: "F" });
            await userRepository.save(user);
            await userRepository.delete(user.id);
            await userRepository.delete(user.id);
            assert.equal(await userRepository.findById(user.id), null);
        }));
}
