import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { defineGroupExpenseScenarios } from "./contracts/group-expenses-contract.js";

defineGroupExpenseScenarios("memoria", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
