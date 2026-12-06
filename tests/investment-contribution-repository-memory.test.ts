import { test } from "node:test";
import assert from "node:assert/strict";
import { InvestmentContributionRecord } from "../src/domain/entities/investment-contribution-record.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineInvestmentContributionRepositoryContract } from "./contracts/investment-contribution-repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineInvestmentContributionRepositoryContract("memory", memoryBackend);

void test("R13: el rollback de la unidad de trabajo descarta los aportes guardados dentro", async () => {
    const { repos } = await memoryBackend();
    const investmentId = crypto.randomUUID();
    const contribution = () =>
        InvestmentContributionRecord.create({
            id: crypto.randomUUID(),
            investmentId,
            groupId: DEMO_GROUP_ID,
            userId: DEMO_USER_ID,
            amountInCents: 10,
        });
    await repos.investmentContributionRepository.save(contribution());
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.investmentContributionRepository.save(contribution());
                throw new Error("falla");
            }),
        /falla/,
    );
    const page = await repos.investmentContributionRepository.search({ page: 1, limit: 10, investmentId });
    assert.equal(page.total, 1);
});
