import { test } from "node:test";
import assert from "node:assert/strict";
import { InvestmentReturnRecord } from "../src/domain/entities/investment-return-record.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineInvestmentReturnRepositoryContract } from "./contracts/investment-return-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineInvestmentReturnRepositoryContract("memory", memoryBackend);

void test("R13: el rollback de la unidad de trabajo descarta los rendimientos guardados dentro", async () => {
    const { repos } = await memoryBackend();
    const investmentId = crypto.randomUUID();
    const record = () =>
        InvestmentReturnRecord.create({
            id: crypto.randomUUID(),
            investmentId,
            groupId: DEMO_GROUP_ID,
            amountInCents: -10,
            description: null,
            registeredBy: DEMO_USER_ID,
        });
    await repos.investmentReturnRepository.save(record());
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.investmentReturnRepository.save(record());
                throw new Error("falla");
            }),
        /falla/,
    );
    const page = await repos.investmentReturnRepository.search({ page: 1, limit: 10, investmentId });
    assert.equal(page.total, 1);
});
