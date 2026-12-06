import { test } from "node:test";
import assert from "node:assert/strict";
import { Investment } from "../src/domain/entities/investment.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineInvestmentRepositoryContract } from "./contracts/investment-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineInvestmentRepositoryContract("memory", memoryBackend);

void test("R13: el rollback de la unidad de trabajo restaura la inversion y descarta el alta", async () => {
    const { repos } = await memoryBackend();
    const create = (name: string) =>
        Investment.create({ id: crypto.randomUUID(), groupId: DEMO_GROUP_ID, name, createdBy: DEMO_USER_ID });
    const investment = create("Fondo");
    await repos.investmentRepository.save(investment);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                const inside = await repos.investmentRepository.findById(investment.id);
                inside?.registerContribution(DEMO_USER_ID, 500);
                if (inside) await repos.investmentRepository.save(inside);
                await repos.investmentRepository.save(create("Otro"));
                throw new Error("falla");
            }),
        /falla/,
    );
    const found = await repos.investmentRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(found.length, 1);
    assert.equal(found[0].investedAmount.amountInCents, 0);
});
