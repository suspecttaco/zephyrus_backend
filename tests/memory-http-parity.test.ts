import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineHttpParityScenarios } from "./contracts/http-parity.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineHttpParityScenarios("memory", async () => {
    const repos = createMemoryRepositories();
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
