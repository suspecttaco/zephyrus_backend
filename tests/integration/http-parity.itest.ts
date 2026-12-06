import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineHttpParityScenarios } from "../contracts/http-parity.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineHttpParityScenarios("postgres", () => createPostgresBackend(dataSource));
