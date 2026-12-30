import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineInstallmentEditContract } from "../contracts/installment-edit-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineInstallmentEditContract("postgres", () => createPostgresBackend(dataSource));
