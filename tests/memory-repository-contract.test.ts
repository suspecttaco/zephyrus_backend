import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineRepositoryContract } from "./contracts/repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
