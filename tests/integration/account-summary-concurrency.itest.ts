import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineAccountSummaryConcurrencyScenarios } from "../contracts/account-summary-concurrency-contract.js";
import { installmentWorldOn } from "../support/installment-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineAccountSummaryConcurrencyScenarios("postgres", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    return { world: await installmentWorldOn(repos), dispose: () => Promise.resolve() };
});
