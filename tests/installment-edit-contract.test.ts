import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineInstallmentEditContract } from "./contracts/installment-edit-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

defineInstallmentEditContract("memoria", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
