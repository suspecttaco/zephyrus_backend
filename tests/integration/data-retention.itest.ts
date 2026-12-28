import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { RunDataRetention } from "../../src/application/data-retention.js";
import { createLogger } from "../../src/application/logging/logger.js";
import type { IDataRetentionRepository } from "../../src/domain/repositories/data-retention-repository.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { defineDataRetentionContract } from "../contracts/data-retention-contract.js";
import type { RetentionRepos } from "../contracts/data-retention-contract.js";
import { startTestAppWith } from "../helpers.js";
import * as world from "../support/limits-world.js";
import { addExpense } from "../support/report-facts.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

// El arnés está tipado con los adaptadores en memoria; comparten los mismos puertos.
async function backend(): Promise<RetentionRepos> {
    const { repos } = await createPostgresBackend(dataSource);
    return repos as unknown as RetentionRepos;
}

defineDataRetentionContract("postgres", backend);

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

const RETENTION_TABLES = ["sesiones_refresco", "tokens_cuenta", "solicitudes_gasto"];

async function rowCounts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const { tableName } of dataSource.entityMetadatas) {
        const [{ total }] = await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${tableName}`);
        counts[tableName] = Number(total);
    }
    return counts;
}

void test("N99 R13: diez años después solo pueden desaparecer datos técnicos", async () => {
    const repos = await backend();
    const app = await startTestAppWith(repos);
    try {
        const account = await world.fundedCashAccount(app);
        const card = await world.created(app, "/cuentas", world.card());
        await world.created(app, "/compras-plazos", world.purchase(card));
        const group = await world.created(app, "/grupohogares", { name: "Casa" });
        const borrower = await world.addUser(app);
        await world.created(app, `/grupohogares/${group}/miembros`, { userId: borrower });
        const category = await world.addCategory(app);
        await world.created(app, "/presupuestos", world.budget(group, category));
        const list = await world.created(app, "/listas-compras", { groupId: group, name: "Super" });
        await world.created(app, `/listas-compras/${list}/items`, { name: "Pan" });
        await world.created(app, "/prestamos", world.loan(group, borrower));
        await world.created(app, "/inversiones", { groupId: group, name: "Fondo" });
        const contact = await world.created(app, "/contactos", { name: "Ana" });
        await world.created(app, "/deudas-personales", world.personalDebt(contact, account));
        await world.created(app, "/deudas-hogar", world.householdDebt(group, borrower, category));
    } finally {
        await app.close();
    }
    const before = await rowCounts();
    assert.ok(Object.values(before).filter((total) => total > 0).length >= 15, JSON.stringify(before));

    const report = await new RunDataRetention(
        repos.dataRetentionRepository,
        undefined,
        createLogger({ level: "silent" }),
    ).execute({ now: daysAgo(-3650) });

    assert.deepEqual(report.failed, []);
    const after = await rowCounts();
    for (const [table, total] of Object.entries(before)) {
        if (!RETENTION_TABLES.includes(table)) assert.equal(after[table], total, table);
    }
    assert.ok((report.databaseBytes ?? 0) > 0);
    assert.ok(report.tables?.some((entry) => entry.table === "audit_logs" && entry.bytes > 0));
});

void test("N99 R15, R17: dos pasadas simultáneas borran cada fila una sola vez", async () => {
    const repos = await backend();
    const expenseId = (await addExpense(repos, { amountInCents: 100 })).id;
    for (let index = 0; index < 20; index += 1) {
        await repos.expenseRequestRepository.save({
            userId: DEMO_USER_ID,
            key: `k${String(index)}`,
            fingerprint: "f",
            expenseId,
            createdAt: daysAgo(40),
        });
    }
    const other = createPostgresRepositories(dataSource).dataRetentionRepository;
    const run = (repository: IDataRetentionRepository) =>
        new RunDataRetention(repository, undefined, createLogger({ level: "silent" })).execute({ now: new Date() });
    const [first, second] = await Promise.all([run(repos.dataRetentionRepository), run(other)]);

    assert.deepEqual([first.failed, second.failed], [[], []]);
    for (const category of ["expense_requests"] as const) {
        assert.equal((first.categories[category] ?? 0) + (second.categories[category] ?? 0), 20, category);
    }
});
