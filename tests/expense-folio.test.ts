import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../src/application/use-cases/create-expense.js";
import { Expense } from "../src/domain/entities/expense.js";
import { formatFolio } from "../src/domain/expense-folio.js";
import { ExpenseSplitMismatchError, InvalidExpenseError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";

function newExpense(folio: number): Expense {
    return Expense.create({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        groupId: DEMO_GROUP_ID,
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Renta",
        amountInCents: 1_000,
        folio,
    });
}

void test("formatFolio rellena a seis dígitos y no trunca los números mayores", () => {
    assert.equal(formatFolio(1), "GAS-000001");
    assert.equal(formatFolio(999_999), "GAS-999999");
    assert.equal(formatFolio(1_234_567), "GAS-1234567");
});

void test("formatFolio rechaza un número que no sea un entero mayor o igual a 1", () => {
    for (const value of [0, -1, 1.5, Number.NaN]) {
        assert.throws(() => formatFolio(value), InvalidExpenseError, String(value));
    }
});

void test("Expense.create rechaza un folio inválido y conserva el válido", () => {
    assert.equal(newExpense(7).folio, 7);
    assert.throws(() => newExpense(0), InvalidExpenseError);
    assert.throws(() => newExpense(2.5), InvalidExpenseError);
});

void test("with() conserva el folio al editar y restore lo respeta", () => {
    const edited = newExpense(4).with({ description: "Luz", amountInCents: 2_000 });
    assert.equal(edited.folio, 4);
    assert.equal(Expense.restore(edited.toProps()).folio, 4);
});

void test("CreateExpense informa el monto inválido antes que el reparto inválido", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const useCase = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    const base = {
        groupId: DEMO_GROUP_ID,
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Renta",
    };
    await assert.rejects(
        useCase.execute({ ...base, amountInCents: 0, split: [{ userId: OTHER_USER_ID, amountInCents: 5 }] }),
        (error: unknown) => error instanceof InvalidExpenseError && error.message.includes("expense amount"),
    );
    await assert.rejects(
        useCase.execute({ ...base, amountInCents: 10, split: [{ userId: OTHER_USER_ID, amountInCents: 5 }] }),
        ExpenseSplitMismatchError,
    );
    assert.equal(await repos.expenseRepository.nextFolio(DEMO_GROUP_ID), 1);
});
