import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPostgresConfig } from "../src/infrastructure/persistence-config.js";
import { runCli, type RunResult } from "./support/process-helpers.js";

const SECRET = "SECRETSENTINEL";
const SEED_PASSWORD = "dev-only-Passw0rd";
const UNREACHABLE_URL = `postgres://u:${SECRET}@127.0.0.1:1/x`;

function assertNoSecret(result: RunResult): void {
    assert.ok(!result.stdout.includes(SECRET));
    assert.ok(!result.stderr.includes(SECRET));
}

void test("sin subcomando imprime el uso y sale con 2", async () => {
    const result = await runCli([], {});
    assert.equal(result.code, 2);
    assert.match(result.stderr, /usage: db <migrate\|rollback\|status\|seed>/);
});

void test("un subcomando desconocido imprime el uso y sale con 2", async () => {
    const result = await runCli(["drop"], { DATABASE_URL: UNREACHABLE_URL });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /usage: db/);
});

for (const command of ["seed", "rollback"]) {
    for (const nodeEnv of ["production", " PRODUCTION "]) {
        void test(`${command} con NODE_ENV="${nodeEnv}" sale con 1 sin intentar conectar`, async () => {
            const result = await runCli([command], { NODE_ENV: nodeEnv, DATABASE_URL: UNREACHABLE_URL });
            assert.equal(result.code, 1);
            assert.match(result.stderr, /seed and rollback are not allowed when NODE_ENV=production/);
            assert.doesNotMatch(result.stderr, /unreachable/);
            assertNoSecret(result);
        });
    }
}

void test("seed sin DATABASE_URL ni contraseña falla primero por DATABASE_URL", async () => {
    const result = await runCli(["seed"], {});
    assert.equal(result.code, 1);
    assert.match(result.stderr, /DATABASE_URL/);
    assert.doesNotMatch(result.stderr, /SEED_DEMO_PASSWORD/);
});

void test("seed sin SEED_DEMO_PASSWORD sale con 1 con el mensaje fijo y sin intentar conectar", async () => {
    const result = await runCli(["seed"], { DATABASE_URL: UNREACHABLE_URL });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SEED_DEMO_PASSWORD is required to seed the database/);
    assert.doesNotMatch(result.stderr, /unreachable/);
    assertNoSecret(result);
});

void test("seed con NODE_ENV=production y sin la variable devuelve el error de producción", async () => {
    const result = await runCli(["seed"], { NODE_ENV: "production", DATABASE_URL: UNREACHABLE_URL });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /seed and rollback are not allowed when NODE_ENV=production/);
    assert.doesNotMatch(result.stderr, /SEED_DEMO_PASSWORD/);
});

void test("seed con un coste de hashing inválido sale con 1 nombrando la variable", async () => {
    const result = await runCli(["seed"], {
        DATABASE_URL: UNREACHABLE_URL,
        SEED_DEMO_PASSWORD: SEED_PASSWORD,
        PASSWORD_HASH_COST: "9",
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PASSWORD_HASH_COST/);
    assert.doesNotMatch(result.stderr, /unreachable/);
});

void test("migrate sin DATABASE_URL sale con 1 nombrando la variable", async () => {
    const result = await runCli(["migrate"], {});
    assert.equal(result.code, 1);
    assert.match(result.stderr, /DATABASE_URL/);
});

void test("una variable inválida sale con 1 nombrando la variable y sin PERSISTENCE_DRIVER", async () => {
    const result = await runCli(["status"], { DATABASE_URL: UNREACHABLE_URL, DATABASE_POOL_MAX: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /DATABASE_POOL_MAX/);
    assertNoSecret(result);
});

for (const command of ["migrate", "status", "rollback", "seed"]) {
    void test(`${command} con la base inalcanzable sale con 1, «database unreachable» y sin la contraseña`, async () => {
        const result = await runCli([command], {
            DATABASE_URL: UNREACHABLE_URL,
            DATABASE_CONNECT_TIMEOUT_MS: "1000",
            PERSISTENCE_DRIVER: "memory",
            SEED_DEMO_PASSWORD: SEED_PASSWORD,
        });
        assert.equal(result.code, 1);
        assert.match(result.stderr, /database unreachable/);
        assertNoSecret(result);
    });
}

void test("loadPostgresConfig no depende de PERSISTENCE_DRIVER y aplica las validaciones de la configuración de Postgres", () => {
    assert.deepEqual(loadPostgresConfig({ DATABASE_URL: "postgres://u:p@h:5432/db" }), {
        driver: "postgres",
        databaseUrl: "postgres://u:p@h:5432/db",
        poolMax: 10,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api",
    });
    assert.throws(() => loadPostgresConfig({}), /DATABASE_URL/);
    assert.throws(() => loadPostgresConfig({ DATABASE_URL: "http://h/db" }), /DATABASE_URL/);
});
