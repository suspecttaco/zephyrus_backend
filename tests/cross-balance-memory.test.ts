import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import {
    defineCrossBalanceRepositoryContract,
    defineCrossBalanceRollbackScenarios,
} from "./contracts/cross-balance-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineCrossBalanceRepositoryContract("memory", memoryBackend);
defineCrossBalanceRollbackScenarios("memory", memoryBackend);
