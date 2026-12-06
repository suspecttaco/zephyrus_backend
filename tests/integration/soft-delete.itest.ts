import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineSoftDeleteScenarios } from "../contracts/soft-delete-scenarios.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineSoftDeleteScenarios("postgres", () => createPostgresBackend(dataSource));
