import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { GroupRole } from "../../src/domain/enums.js";
import type { Persistence } from "../../src/infrastructure/persistence.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "./fixtures.js";
import { testFolio } from "../support/folio.js";

const REPOSITORIES = [
    "accountRepository",
    "movementRepository",
    "installmentPurchaseRepository",
    "userRepository",
    "groupRepository",
    "groupMembershipRepository",
    "expenseCategoryRepository",
    "expenseRepository",
    "expenseParticipationRepository",
    "settlementRepository",
    "budgetRepository",
    "crossBalanceRepository",
] as const;

export function definePersistenceChecks(label: string, open: () => Promise<Persistence>): void {
    void test(`${label}: la persistencia expone los doce repositorios y la unidad de trabajo`, async () => {
        const persistence = await open();
        try {
            for (const name of REPOSITORIES) {
                assert.equal(typeof persistence[name], "object", name);
                assert.notEqual(persistence[name], null, name);
            }
            assert.equal(typeof persistence.unitOfWork.run, "function");
        } finally {
            await persistence.close();
        }
    });

    void test(`${label}: un fallo dentro de la unidad de trabajo no deja filas en las seis tablas de grupos`, async () => {
        const persistence = await open();
        try {
            await seedFixtures(persistence);
            const group = Group.create({ id: randomUUID(), name: "Efímero", createdBy: DEMO_USER_ID });
            const category = ExpenseCategory.create({ id: randomUUID(), name: "Efímera" });
            const expense = Expense.create({
                id: randomUUID(),
                groupId: group.id,
                folio: testFolio(),
                paidBy: DEMO_USER_ID,
                categoryId: category.id,
                description: "Gasto",
                amountInCents: 1_000,
            });
            const participation = ExpenseParticipation.create({
                id: randomUUID(),
                expenseId: expense.id,
                userId: OTHER_USER_ID,
                amountInCents: 1_000,
            });
            const settlement = SettlementPayment.create({
                id: randomUUID(),
                groupId: group.id,
                fromUserId: OTHER_USER_ID,
                toUserId: DEMO_USER_ID,
                amountInCents: 500,
            });
            const failure = new Error("boom");
            await assert.rejects(
                persistence.unitOfWork.run(async () => {
                    await persistence.groupRepository.save(group);
                    await persistence.groupMembershipRepository.save(
                        new GroupMembership({ groupId: group.id, userId: DEMO_USER_ID, role: GroupRole.GROUP_ADMIN }),
                    );
                    await persistence.expenseCategoryRepository.save(category);
                    await persistence.expenseRepository.save(expense);
                    await persistence.expenseParticipationRepository.save(participation);
                    await persistence.settlementRepository.save(settlement);
                    throw failure;
                }),
                (thrown) => thrown === failure,
            );
            assert.equal(await persistence.groupRepository.findById(group.id, { includeDeleted: true }), null);
            assert.equal(await persistence.groupMembershipRepository.find(group.id, DEMO_USER_ID), null);
            assert.equal(await persistence.expenseCategoryRepository.findById(category.id), null);
            assert.equal(await persistence.expenseRepository.findById(expense.id, { includeDeleted: true }), null);
            assert.equal(
                await persistence.expenseParticipationRepository.findById(participation.id, { includeDeleted: true }),
                null,
            );
            assert.equal(
                await persistence.settlementRepository.findById(settlement.id, { includeDeleted: true }),
                null,
            );
        } finally {
            await persistence.close();
        }
    });
}
