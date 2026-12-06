import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineNotificationRepositoryContract } from "./contracts/notification-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineNotificationRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
