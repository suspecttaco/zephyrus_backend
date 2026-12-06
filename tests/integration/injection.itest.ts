import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const HOSTILE_VALUES = [
    "'",
    `"`,
    "'); DROP TABLE accounts;--",
    "% _ \\",
    "' OR '1'='1",
    "\\'; DELETE FROM users; --",
    "${jndi:ldap://x}",
];

let dataSource: DataSource;
let repos: ContractRepositories;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    repos = (await createPostgresBackend(dataSource)).repos;
});

async function tableExists(name: string): Promise<boolean> {
    const rows = await dataSource.query<unknown[]>(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
        [name],
    );
    return rows.length === 1;
}

void test("valores hostiles en nombre y descripción se guardan y leen literalmente", async () => {
    for (const value of HOSTILE_VALUES) {
        const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: value, type: AccountType.CASH });
        await repos.accountRepository.save(account);
        const movement = Movement.create({
            id: randomUUID(),
            accountId: account.id,
            type: MovementType.INCOME,
            amountInCents: 1,
            description: value,
        });
        await repos.movementRepository.save(movement);

        assert.equal((await repos.accountRepository.findById(account.id))?.name, value);
        assert.equal((await repos.movementRepository.findById(movement.id))?.description, value);
    }
    assert.equal(await tableExists("accounts"), true);
    assert.equal(await tableExists("users"), true);
    assert.equal((await repos.accountRepository.findByUser(DEMO_USER_ID)).length, HOSTILE_VALUES.length);
});

void test("findByEmail con payloads de inyección devuelve null y no altera datos", async () => {
    for (const value of HOSTILE_VALUES) {
        assert.equal(await repos.userRepository.findByEmail(value), null);
    }
    assert.ok(await repos.userRepository.findByEmail("demo@example.test"));
});

void test("ids hostiles no UUID no llegan a la base de datos", async () => {
    for (const value of HOSTILE_VALUES) {
        assert.equal(await repos.accountRepository.findById(value), null);
        assert.deepEqual(await repos.movementRepository.findByAccount(value), []);
        assert.deepEqual(await repos.accountRepository.findByUser(value), []);
    }
    assert.equal(await tableExists("movements"), true);
});

void test("un correo hostil válido se guarda literalmente y se recupera por findByEmail", async () => {
    const email = "o'brien+%_@example.test";
    const user = User.create({ id: randomUUID(), email, passwordHash: "'); DROP TABLE users;--", name: "x" });
    await repos.userRepository.save(user);
    const found = await repos.userRepository.findByEmail(email.toUpperCase());
    assert.equal(found?.id, user.id);
    assert.equal(found.passwordHash, "'); DROP TABLE users;--");
    assert.equal(await repos.userRepository.findByEmail("o'brien+%_@example.tes"), null);
});

void test("R14: summarize con ids de hogar hostiles devuelve ceros sin tocar la base ni las tablas de la proyeccion", async () => {
    for (const value of HOSTILE_VALUES) {
        const summary = await repos.householdProjectionRepository.summarize(value, {});
        assert.equal(summary.expenses.count, 0, value);
        assert.equal(summary.settlements.byStatus.length, 5, value);
    }
    for (const table of ["proy_gastos", "proy_liquidaciones", "proyecciones_checkpoint", "accounts"]) {
        assert.ok(await tableExists(table), table);
    }
});

void test("R14: un filtro de fechas se envia como parametro y las consultas de la proyeccion no interpolan datos", async () => {
    const groupId = randomUUID();
    await repos.householdProjectionRepository.upsertExpense(
        {
            id: randomUUID(),
            groupId,
            categoryId: randomUUID(),
            paidBy: randomUUID(),
            amountInCents: 10,
            date: new Date("2026-11-10T00:00:00.000Z"),
            deleted: false,
        },
        1,
    );
    const summary = await repos.householdProjectionRepository.summarize(groupId, {
        from: new Date("2026-11-10T00:00:00.000Z"),
        to: new Date("2026-11-11T00:00:00.000Z"),
    });
    assert.equal(summary.expenses.count, 1);
    const source = readFileSync(
        join(import.meta.dirname, "../../src/infrastructure/postgres/postgres-household-projection-repository.ts"),
        "utf8",
    );
    assert.doesNotMatch(source, /\$\{(?!where\}|String\(params\.length\)\})[^}]*\}/);
});
