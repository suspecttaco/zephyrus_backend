import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import {
    defineAdminAuditVisibilityContract,
    defineAdminEventVisibilityContract,
} from "./contracts/admin-visibility-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";

const backend = async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
};

defineAdminEventVisibilityContract("memory", backend);
defineAdminAuditVisibilityContract("memory", backend);
