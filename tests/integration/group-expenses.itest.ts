import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { ForeignKeyViolationError } from "../../src/domain/errors.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "../contracts/fixtures.js";
import { defineGroupExpenseScenarios } from "../contracts/group-expenses-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineGroupExpenseScenarios("postgres", () => createPostgresBackend(dataSource));

void test("postgres: un participante inexistente viola la clave foránea y no deja gasto ni participaciones", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const useCase = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    await assert.rejects(
        useCase.execute({
            groupId: DEMO_GROUP_ID,
            paidBy: DEMO_USER_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            amountInCents: 1_000,
            description: "Cena",
            split: [
                { userId: DEMO_USER_ID, amountInCents: 500 },
                { userId: randomUUID(), amountInCents: 500 },
            ],
        }),
        ForeignKeyViolationError,
    );
    assert.equal((await repos.expenseRepository.search({ page: 1, limit: 10, includeDeleted: true })).total, 0);
    assert.equal(
        (await repos.expenseParticipationRepository.list({ page: 1, limit: 10, includeDeleted: true })).total,
        0,
    );
});
