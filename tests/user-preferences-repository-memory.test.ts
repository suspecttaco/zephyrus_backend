import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineUserPreferencesRepositoryContract } from "./contracts/user-preferences-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineUserPreferencesRepositoryContract("memory", memoryBackend);
