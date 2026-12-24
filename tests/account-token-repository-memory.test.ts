import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineAccountTokenRepositoryContract } from "./contracts/account-token-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineAccountTokenRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
