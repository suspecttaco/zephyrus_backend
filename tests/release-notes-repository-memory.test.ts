import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { defineReleaseNoteRepositoryContract } from "./contracts/release-note-repository-contract.js";

defineReleaseNoteRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});
