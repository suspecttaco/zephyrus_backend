import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { defineMonthlyMovementFactsContract } from "../contracts/monthly-movement-facts-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineMonthlyMovementFactsContract("postgres", () => createPostgresBackend(dataSource));

void test("R11: la consulta mensual resuelve 5000 movimientos de varias cuentas en una sola lectura acotada", async () => {
    const backend = await createPostgresBackend(dataSource);
    try {
        const repos = createPostgresRepositories(dataSource);
        const accountIds: string[] = [];
        for (let index = 0; index < 5; index += 1) {
            const account = Account.create({
                id: randomUUID(),
                userId: DEMO_USER_ID,
                name: `Cuenta ${String(index)}`,
                type: AccountType.DEBIT,
            });
            await repos.accountRepository.save(account);
            accountIds.push(account.id);
        }
        await dataSource.query(
            `INSERT INTO movements (id, account_id, type, amount_cents, category, description, date, created_at)
             SELECT gen_random_uuid(), ($1::uuid[])[(n % 5) + 1], 'EXPENSE', 100 + n, 'GROCERIES', 'Sintético',
                    timestamptz '2026-11-01T06:00:00Z' + (n * 5 || ' minutes')::interval, timestamptz '2026-11-01T06:00:00Z'
             FROM generate_series(1, 5000) AS n`,
            [accountIds],
        );
        const range = { from: new Date("2026-11-01T06:00:00Z"), to: new Date("2026-12-01T06:00:00Z") };

        const started = performance.now();
        const facts = await repos.reportDataRepository.monthlyMovementFacts(accountIds, range, 6000);
        const elapsedMs = performance.now() - started;

        assert.equal(facts.length, 5000);
        assert.ok(elapsedMs < 1000, `la lectura tardó ${elapsedMs.toFixed(0)} ms`);
        assert.equal((await repos.reportDataRepository.monthlyMovementFacts(accountIds, range, 100)).length, 100);
    } finally {
        await backend.dispose();
    }
});
