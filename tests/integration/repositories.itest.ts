import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineRepositoryContract } from "../contracts/repository-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineRepositoryContract("postgres", () => createPostgresBackend(dataSource));
