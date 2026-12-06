import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import {
    defineHouseholdDebtRepositoryContract,
    seedDebtWorld,
} from "./contracts/household-debt-repository-contract.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineHouseholdDebtRepositoryContract("memory", memoryBackend);

void test("R22: el rollback de la unidad de trabajo descarta el alta de la deuda y del cobro", async () => {
    const { repos } = await memoryBackend();
    const world = await seedDebtWorld(repos);
    const debt = world.debtOn((await world.expense()).id);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.householdDebtRepository.save(debt);
            throw new Error("fallo");
        }),
        /fallo/,
    );
    assert.equal(await repos.householdDebtRepository.findById(debt.id), null);
    await repos.householdDebtRepository.save(debt);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.householdDebtRepository.save(debt.applyCollection(300, new Date()));
            throw new Error("fallo");
        }),
        /fallo/,
    );
    assert.equal((await repos.householdDebtRepository.findById(debt.id))?.collectedInCents, 0);
});
