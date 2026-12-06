import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import { Account } from "../../src/domain/entities/account.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_ADMIN_USER_ID, seedDevelopmentData } from "../../src/infrastructure/seed/development-seed.js";
import { OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { fastPasswordHasher, seedInputs, SEED_TEST_PASSWORD, spyHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
    repos = createPostgresRepositories(dataSource);
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
});

interface UserRecord {
    id: string;
    seq: string;
    email: string;
    name: string;
    role: string;
    password_hash: string;
    created_at: Date;
}

function usersTable(): Promise<UserRecord[]> {
    return dataSource.query<UserRecord[]>(
        `SELECT id, seq, email, name, role, password_hash, created_at FROM users ORDER BY seq`,
    );
}

void test("el seed crea el usuario demo y el administrador con rol y hash bcrypt", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const rows = await usersTable();
    assert.equal(rows.length, 2);
    const demo = rows.find((row) => row.id === DEMO_FIXTURE_USER_ID);
    const admin = rows.find((row) => row.id === DEMO_ADMIN_USER_ID);
    assert.deepEqual([demo?.email, demo?.name, demo?.role], ["demo@zephyrus.test", "Demo User", "MEMBER"]);
    assert.deepEqual(
        [admin?.email, admin?.name, admin?.role],
        ["admin@zephyrus.test", "Demo Admin", "HOUSEHOLD_ADMIN"],
    );
    assert.match(demo?.password_hash ?? "", /^\$2b\$/);
    assert.match(admin?.password_hash ?? "", /^\$2b\$/);
    assert.notEqual(demo?.password_hash, admin?.password_hash);
});

void test("sembrar dos veces conserva el conteo, el seq y el createdAt", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const first = await usersTable();
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    assert.deepEqual(await usersTable(), first);
});

void test("volver a sembrar restaura un nombre y un rol alterados", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const first = await usersTable();
    await dataSource.query(`UPDATE users SET name = 'Changed', role = 'HOUSEHOLD_ADMIN' WHERE id = $1`, [
        DEMO_FIXTURE_USER_ID,
    ]);
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    assert.deepEqual(await usersTable(), first);
});

void test("el seed no altera a otros usuarios ni a sus cuentas", async () => {
    await seedFixtures(repos);
    const account = Account.create({ id: randomUUID(), userId: OTHER_USER_ID, name: "Ajena", type: AccountType.CASH });
    await repos.accountRepository.save(account);
    const others = async () => ({
        users: (await usersTable()).filter((row) => row.id === OTHER_USER_ID),
        accounts: await dataSource.query<unknown[]>(`SELECT * FROM accounts`),
    });
    const before = await others();
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    assert.deepEqual(await others(), before);
});

void test("un correo canónico de otro id falla con UniqueConstraintViolationError y revierte al demo", async () => {
    await repos.userRepository.save(
        User.create({ id: randomUUID(), email: "admin@zephyrus.test", passwordHash: "x", name: "Squatter" }),
    );
    await assert.rejects(seedDevelopmentData({ ...repos, ...seedInputs() }), UniqueConstraintViolationError);
    assert.equal(await repos.userRepository.findById(DEMO_FIXTURE_USER_ID), null);
    assert.equal(await repos.userRepository.findById(DEMO_ADMIN_USER_ID), null);
    assert.equal((await usersTable()).length, 1);
});

void test("el usuario sembrado satisface la FK y permite guardar una cuenta del demo", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const account = Account.create({
        id: randomUUID(),
        userId: DEMO_FIXTURE_USER_ID,
        name: "Efectivo",
        type: AccountType.CASH,
    });
    await repos.accountRepository.save(account);
    assert.equal((await repos.accountRepository.findByUser(DEMO_FIXTURE_USER_ID)).length, 1);
    assert.equal((await repos.userRepository.findById(DEMO_ADMIN_USER_ID))?.role, UserRole.HOUSEHOLD_ADMIN);
});

void test("sembrar dos veces conserva los hashes y no calcula ninguno nuevo", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const first = await usersTable();
    const spy = spyHasher(fastPasswordHasher());
    await seedDevelopmentData({ ...repos, passwordHasher: spy, password: SEED_TEST_PASSWORD });
    assert.deepEqual(spy.calls.hash, []);
    assert.deepEqual(await usersTable(), first);
});

void test("el seed reconcilia una fila con el marcador «!» heredado conservando seq y created_at", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const first = await usersTable();
    await dataSource.query(`UPDATE users SET password_hash = '!'`);
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const after = await usersTable();
    assert.equal(after.filter((row) => row.password_hash === "!").length, 0);
    assert.deepEqual(
        after.map((row) => [row.id, row.seq, row.created_at.getTime()]),
        first.map((row) => [row.id, row.seq, row.created_at.getTime()]),
    );
    const hasher = fastPasswordHasher();
    for (const row of after) assert.equal(await hasher.verify(SEED_TEST_PASSWORD, row.password_hash), true);
});
