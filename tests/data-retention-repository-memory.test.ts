import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineDataRetentionContract } from "./contracts/data-retention-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineDataRetentionContract("memoria", async () => {
    const repos = createMemoryRepositories();
    await seedFixtures(repos);
    return repos;
});
