import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { connectTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";
import { runCli, type RunResult } from "../support/process-helpers.js";
import { LoginUser } from "../../src/application/use-cases/login-user.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createBcryptPasswordHasher } from "../../src/infrastructure/security/bcrypt-password-hasher.js";
import { DEFAULT_PASSWORD_HASHING_CONFIG } from "../../src/infrastructure/security/password-hashing-config.js";
import { fastPasswordHasher, SEED_TEST_PASSWORD } from "../support/hasher-support.js";

const ALL_NAMES = [
    "CreateUsers1793786400000",
    "AddUserRole1793786460000",
    "CreateFinanceCore1793786520000",
    "UseHouseholdRoles1793786580000",
    "CreateHouseholdGroups1793786640000",
    "CreateExpenseCatalog1793786700000",
    "CreateExpensesAndSettlements1793786760000",
    "CreateBudgets1793786820000",
    "CreateCrossBalances1793786880000",
    "CreateSettlementHistory1793786940000",
    "CreateNotifications1793787000000",
    "CreateDomainEvents1793787060000",
    "CreateAuditLogs1793787120000",
    "CreateHouseholdProjection1793787180000",
    "AddSecurityAuditToAuditLogs1793787240000",
    "AddReportIndexes1793787300000",
    "AddExpenseFolio1793787360000",
    "CreateLoans1793787420000",
    "CreateInvestments1793787480000",
    "CreateShoppingLists1793787540000",
    "CardCutoffNotifications1793787600000",
    "MovementsAccountDateIndexes1793787660000",
    "CardPaymentDueDays1793787720000",
    "InstallmentsAutoCharge1793787780000",
    "InstallmentPartialCredit1793787840000",
    "CreateContacts1793787900000",
    "CreatePersonalDebts1793787960000",
    "CreateHouseholdDebts1793788080000",
    "AddExpenseShoppingList1793788140000",
    "RecurringPayments1793788200000",
    "SessionRefresh1793788260000",
    "UserPreferences1793788320000",
    "CreateExpenseRequests1793788380000",
    "AccountRecovery1793788440000",
    "AccountChangeCode1793788500000",
    "AccountDeletion1793788560000",
    "SpanishMovementDescriptions1793788620000",
    "InstallmentsCycleStart1793788680000",
    "InstallmentPostingDate1793788740000",
    "GoogleSignIn1793788800000",
    "SystemAdminRole1793788860000",
    "CreateUserFeedback1793788920000",
    "AccountSupport1793788980000",
    "CreateHouseholdInvitations1793789040000",
    "PaymentReminders1793789100000",
    "EditableCategories1793789160000",
    "InstallmentPurchaseEdit1793789220000",
    "CreateReleaseNotes1793789280000",
    "LoadReleaseNotesHistory1793789340000",
    "ReleaseNoteNotifications1793789400000",
];

let dataSource: DataSource;

before(async () => {
    dataSource = await connectTestDataSource({ dropSchema: true });
});

after(async () => {
    await dataSource.destroy();
});

function cliEnv(url = resolveTestDatabase().url): Record<string, string> {
    return { DATABASE_URL: url, DATABASE_CONNECT_TIMEOUT_MS: "3000", SEED_DEMO_PASSWORD: SEED_TEST_PASSWORD };
}

function cliEnvWithoutSeedPassword(): Record<string, string> {
    const env = cliEnv();
    delete env.SEED_DEMO_PASSWORD;
    return env;
}

async function passwordHashes(): Promise<string[]> {
    const rows = await dataSource.query<{ password_hash: string }[]>(`SELECT password_hash FROM users ORDER BY seq`);
    return rows.map((row) => row.password_hash);
}

function urlWith(change: (url: URL) => void): string {
    const url = new URL(resolveTestDatabase().url);
    change(url);
    return url.toString();
}

async function resetEmpty(): Promise<void> {
    await dataSource.query(`DROP SCHEMA public CASCADE`);
    await dataSource.query(`CREATE SCHEMA public`);
}

async function tableNames(): Promise<string[]> {
    const rows = await dataSource.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return rows.map((row) => row.table_name);
}

function ok(result: RunResult): RunResult {
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    return result;
}

void test("migrate aplica todas las migraciones y un segundo migrate dice «up to date»", async () => {
    await resetEmpty();
    const first = ok(await runCli(["migrate"], cliEnv()));
    assert.equal(first.stdout.trim(), `applied: ${ALL_NAMES.join(", ")}`);
    const second = ok(await runCli(["migrate"], cliEnv()));
    assert.equal(second.stdout.trim(), "database schema is up to date");
});

void test("status en una base nueva lista todo como pendiente y no crea schema_migrations", async () => {
    await resetEmpty();
    const result = ok(await runCli(["status"], cliEnv()));
    assert.deepEqual(
        result.stdout.trim().split("\n"),
        ALL_NAMES.map((name) => `[ ] ${name}`),
    );
    assert.deepEqual(await tableNames(), []);
});

void test("status tras migrate marca todo como aplicado", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    const result = ok(await runCli(["status"], cliEnv()));
    assert.deepEqual(
        result.stdout.trim().split("\n"),
        ALL_NAMES.map((name) => `[x] ${name}`),
    );
});

void test("rollback revierte de una en una en orden inverso y luego dice «nothing to revert»", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    for (const name of [...ALL_NAMES].reverse()) {
        assert.equal(ok(await runCli(["rollback"], cliEnv())).stdout.trim(), `reverted: ${name}`);
    }
    assert.equal(ok(await runCli(["rollback"], cliEnv())).stdout.trim(), "nothing to revert");
    assert.deepEqual(await tableNames(), ["schema_migrations"]);
});

void test("seed sin migrar sale con 1 y el mensaje de esquema desactualizado", async () => {
    await resetEmpty();
    const result = await runCli(["seed"], cliEnv());
    assert.equal(result.code, 1);
    assert.match(result.stderr, /database schema is not up to date; run the migrate command \(npm run db:migrate\)/);
    assert.deepEqual(await tableNames(), []);
});

void test("seed sobre una base migrada sale con 0 y es repetible", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    const first = ok(await runCli(["seed"], cliEnv()));
    assert.match(
        first.stdout,
        /^seeded: demo 11111111-1111-4111-8111-111111111111 \(MEMBER\), admin aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa \(SYSTEM_ADMIN\)$/m,
    );
    ok(await runCli(["seed"], cliEnv()));
    const rows = await dataSource.query<unknown[]>(`SELECT 1 FROM users`);
    assert.equal(rows.length, 2);
});

void test("seed sin SEED_DEMO_PASSWORD sale con 1 con el mensaje fijo y no toca la base", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    const result = await runCli(["seed"], cliEnvWithoutSeedPassword());
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SEED_DEMO_PASSWORD is required to seed the database/);
    assert.deepEqual(await passwordHashes(), []);
});

void test("seed deja hashes bcrypt, ninguna fila con «!», y repetirlo no los cambia", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    ok(await runCli(["seed"], cliEnv()));
    const first = await passwordHashes();
    assert.equal(first.length, 2);
    assert.ok(first.every((hash) => hash.startsWith("$2b$")));
    assert.ok(!first.includes("!"));
    assert.notEqual(first[0], first[1]);
    assert.ok(!first.includes(SEED_TEST_PASSWORD));
    ok(await runCli(["seed"], cliEnv()));
    assert.deepEqual(await passwordHashes(), first);
});

void test("seed reconcilia filas con el marcador «!» heredado y la contraseña sembrada verifica", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    ok(await runCli(["seed"], cliEnv()));
    await dataSource.query(`UPDATE users SET password_hash = '!'`);
    ok(await runCli(["seed"], cliEnv()));
    const hashes = await passwordHashes();
    assert.ok(!hashes.includes("!"));
    const hasher = fastPasswordHasher();
    const verified = [];
    for (const hash of hashes) verified.push(await hasher.verify(SEED_TEST_PASSWORD, hash));
    assert.deepEqual(verified, [true, true]);
});

void test("LoginUser inicia sesión en Postgres con los usuarios sembrados por el CLI", async () => {
    await resetEmpty();
    ok(await runCli(["migrate"], cliEnv()));
    ok(await runCli(["seed"], cliEnv()));
    const login = new LoginUser(
        createPostgresRepositories(dataSource).userRepository,
        createBcryptPasswordHasher(DEFAULT_PASSWORD_HASHING_CONFIG),
    );
    const demo = await login.execute({ email: "demo@zephyrus.test", password: SEED_TEST_PASSWORD });
    const admin = await login.execute({ email: "admin@zephyrus.test", password: SEED_TEST_PASSWORD });
    assert.deepEqual([demo.role, admin.role], ["MEMBER", "SYSTEM_ADMIN"]);
});

void test("una base inexistente sale con 1 y «database does not exist»", async () => {
    const result = await runCli(
        ["status"],
        cliEnv(
            urlWith((url) => {
                url.pathname = "/no_such_db_test";
            }),
        ),
    );
    assert.equal(result.code, 1);
    assert.match(result.stderr, /database does not exist; create it first/);
});

void test("una contraseña errónea sale con 1 y «authentication failed» sin mostrarla", async () => {
    const result = await runCli(
        ["status"],
        cliEnv(
            urlWith((url) => {
                url.password = "WRONGPASSWORDSENTINEL";
            }),
        ),
    );
    assert.equal(result.code, 1);
    assert.match(result.stderr, /database authentication failed/);
    assert.ok(!result.stdout.includes("WRONGPASSWORDSENTINEL"));
    assert.ok(!result.stderr.includes("WRONGPASSWORDSENTINEL"));
});

void test("tres procesos migrate simultáneos terminan con 0 y solo uno aplica todas las migraciones", async () => {
    await resetEmpty();
    const results = await Promise.all([1, 2, 3].map(() => runCli(["migrate"], cliEnv())));
    for (const result of results) ok(result);
    const applied = results.filter((result) => result.stdout.startsWith("applied:"));
    assert.equal(applied.length, 1);
    assert.equal(applied[0].stdout.trim(), `applied: ${ALL_NAMES.join(", ")}`);
    assert.equal(results.filter((result) => result.stdout.trim() === "database schema is up to date").length, 2);
    const recorded = await dataSource.query<unknown[]>(`SELECT 1 FROM schema_migrations`);
    assert.equal(recorded.length, ALL_NAMES.length);
});
