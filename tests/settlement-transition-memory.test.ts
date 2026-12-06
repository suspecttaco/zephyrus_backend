import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { defineSettlementTransitionScenarios } from "./contracts/settlement-transition-contract.js";

defineSettlementTransitionScenarios("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
