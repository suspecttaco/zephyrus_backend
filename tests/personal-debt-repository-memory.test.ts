import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { definePersonalDebtRepositoryContract, seedWorld } from "./contracts/personal-debt-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

definePersonalDebtRepositoryContract("memory", memoryBackend);

void test("R23: el rollback de la unidad de trabajo descarta el alta de la deuda y del cobro", async () => {
    const { repos } = await memoryBackend();
    const world = await seedWorld(repos);
    const debt = world.debtOn((await world.expense()).id);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.personalDebtRepository.save(debt);
            throw new Error("fallo");
        }),
        /fallo/,
    );
    assert.equal(await repos.personalDebtRepository.findById(debt.id), null);
    await repos.personalDebtRepository.save(debt);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.personalDebtRepository.save(debt.applyCollection(300, new Date()));
            throw new Error("fallo");
        }),
        /fallo/,
    );
    assert.equal((await repos.personalDebtRepository.findById(debt.id))?.collectedInCents, 0);
});
