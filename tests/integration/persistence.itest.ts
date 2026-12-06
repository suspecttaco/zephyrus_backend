import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { createPersistence } from "../../src/infrastructure/persistence.js";
import { definePersistenceChecks } from "../contracts/persistence-contract.js";
import { openTestDataSource, resetTables, resolveTestDatabase } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

definePersistenceChecks("postgres", async () => {
    await resetTables(dataSource);
    return createPersistence({
        driver: "postgres",
        databaseUrl: resolveTestDatabase().url,
        poolMax: 3,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api-persistence-test",
    });
});
