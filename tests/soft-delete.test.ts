import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Expense } from "../src/domain/entities/expense.js";
import { Group } from "../src/domain/entities/group.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, seedFixtures } from "./contracts/fixtures.js";
import { defineSoftDeleteScenarios } from "./contracts/soft-delete-scenarios.js";
import { testFolio } from "./support/folio.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineSoftDeleteScenarios("memoria", memoryBackend);

void test("memoria: un borrado lógico con fecha anterior a la creación lanza DomainValidationError", async () => {
    const { repos } = await memoryBackend();
    const expense = Expense.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "Gasto",
        amountInCents: 1,
    });
    await repos.expenseRepository.save(expense);
    const group = Group.create({ id: randomUUID(), name: "Hogar", createdBy: DEMO_USER_ID });
    await repos.groupRepository.save(group);
    const longAgo = new Date("2000-01-01T00:00:00.000Z");
    await assert.rejects(repos.expenseRepository.softDelete(expense.id, longAgo), DomainValidationError);
    await assert.rejects(repos.groupRepository.softDelete(group.id, longAgo), DomainValidationError);
    assert.ok(await repos.expenseRepository.findById(expense.id));
    assert.ok(await repos.groupRepository.findById(group.id));
});

void test("memoria: la memoria no comprueba claves foráneas y conserva la entidad eliminada al guardar de nuevo", async () => {
    const { repos } = await memoryBackend();
    const orphan = Expense.create({
        id: randomUUID(),
        groupId: randomUUID(),
        folio: testFolio(),
        paidBy: randomUUID(),
        categoryId: randomUUID(),
        description: "Sin padres",
        amountInCents: 5,
    });
    await repos.expenseRepository.save(orphan);
    assert.ok(await repos.expenseRepository.findById(orphan.id));
    await repos.userRepository.delete(DEMO_USER_ID);
    assert.equal(await repos.userRepository.findById(DEMO_USER_ID), null);
});
