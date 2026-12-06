import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineSettlementHistoryRepositoryContract } from "./contracts/settlement-history-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineSettlementHistoryRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
