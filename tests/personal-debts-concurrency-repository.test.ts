import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { definePersonalDebtConcurrencyScenarios } from "./contracts/personal-debt-concurrency-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

definePersonalDebtConcurrencyScenarios("memoria", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
