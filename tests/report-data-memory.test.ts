import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineReportDataContract } from "./contracts/report-data-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineReportDataContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
