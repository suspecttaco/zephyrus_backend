import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineReportDataContract } from "../contracts/report-data-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineReportDataContract("postgres", () => createPostgresBackend(dataSource));
