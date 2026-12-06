import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineContactConcurrencyScenarios } from "./contracts/contact-concurrency-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineContactConcurrencyScenarios("memoria", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
