import { after, before } from "node:test";
import type { DataSource } from "typeorm";
import { defineInstallmentPurchaseRepositoryContract } from "../contracts/installment-purchase-repository-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

// Los CHECK de progreso y la FK de la cuenta ya se prueban en constraints.itest.ts.
defineInstallmentPurchaseRepositoryContract("postgres", () => createPostgresBackend(dataSource));
