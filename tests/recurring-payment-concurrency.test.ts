import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineRecurringPaymentConcurrencyScenarios } from "./contracts/recurring-payment-concurrency-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineRecurringPaymentConcurrencyScenarios("memoria", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
