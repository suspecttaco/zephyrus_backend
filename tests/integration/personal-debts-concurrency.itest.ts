import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { definePersonalDebtConcurrencyScenarios } from "../contracts/personal-debt-concurrency-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

definePersonalDebtConcurrencyScenarios("postgres", () => createPostgresBackend(dataSource));
