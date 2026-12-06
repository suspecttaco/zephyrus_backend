import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, loadPersistenceConfig } from "../src/infrastructure/persistence-config.js";

const SECRET = "SECRETSENTINEL";
const URL_WITH_SECRET = `postgres://app:${SECRET}@db.internal:5432/zephyrus`;

void test("sin variables el backend es memoria", () => {
    assert.deepEqual(loadPersistenceConfig({}), { driver: "memory" });
    assert.deepEqual(loadPersistenceConfig({ PERSISTENCE_DRIVER: "" }), { driver: "memory" });
});

void test("memoria ignora las variables de base de datos", () => {
    const env = { PERSISTENCE_DRIVER: "memory", DATABASE_URL: "not a url", DATABASE_POOL_MAX: "abc" };
    assert.deepEqual(loadPersistenceConfig(env), { driver: "memory" });
});

void test("postgres aplica valores por defecto de pool y timeout", () => {
    assert.deepEqual(loadPersistenceConfig({ PERSISTENCE_DRIVER: "postgres", DATABASE_URL: URL_WITH_SECRET }), {
        driver: "postgres",
        databaseUrl: URL_WITH_SECRET,
        poolMax: 10,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api",
    });
});

void test("postgres acepta postgresql:// y valores explícitos", () => {
    const config = loadPersistenceConfig({
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: "postgresql://u:p@localhost/db",
        DATABASE_POOL_MAX: "50",
        DATABASE_CONNECT_TIMEOUT_MS: "1000",
    });
    assert.equal(config.driver, "postgres");
    assert.equal(config.poolMax, 50);
    assert.equal(config.connectTimeoutMs, 1000);
});

function assertConfigError(env: NodeJS.ProcessEnv, variable: string, forbidden: string[] = []): void {
    assert.throws(
        () => loadPersistenceConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof ConfigError);
            assert.ok(error.message.includes(variable), error.message);
            for (const value of [SECRET, URL_WITH_SECRET, ...forbidden]) {
                assert.ok(!error.message.includes(value), error.message);
            }
            return true;
        },
    );
}

const postgres = { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: URL_WITH_SECRET };

void test("configuraciones inválidas lanzan ConfigError que nombra la variable sin valores", () => {
    assertConfigError({ PERSISTENCE_DRIVER: "oracle" }, "PERSISTENCE_DRIVER", ["oracle"]);
    assertConfigError({ PERSISTENCE_DRIVER: "postgres" }, "DATABASE_URL");
    assertConfigError({ PERSISTENCE_DRIVER: "postgres", DATABASE_URL: "" }, "DATABASE_URL");
    assertConfigError({ PERSISTENCE_DRIVER: "postgres", DATABASE_URL: `mysql://app:${SECRET}@h/db` }, "DATABASE_URL");
    assertConfigError({ PERSISTENCE_DRIVER: "postgres", DATABASE_URL: `://${SECRET} nope` }, "DATABASE_URL");
});

void test("pool y timeout fuera de rango o no enteros se rechazan sin eco del valor", () => {
    for (const value of ["0", "51", "abc", "1.5", "-1"]) {
        assertConfigError({ ...postgres, DATABASE_POOL_MAX: value }, "DATABASE_POOL_MAX", [`${value} `]);
    }
    for (const value of ["999", "60001", "x"]) {
        assertConfigError({ ...postgres, DATABASE_CONNECT_TIMEOUT_MS: value }, "DATABASE_CONNECT_TIMEOUT_MS");
    }
});

void test(".env.example documenta las siete claves", () => {
    const text = readFileSync(join(import.meta.dirname, "..", ".env.example"), "utf8");
    for (const key of [
        "NODE_ENV",
        "PORT",
        "PERSISTENCE_DRIVER",
        "DATABASE_URL",
        "DATABASE_POOL_MAX",
        "DATABASE_CONNECT_TIMEOUT_MS",
        "TEST_DATABASE_URL",
    ]) {
        assert.match(text, new RegExp(`^${key}=`, "m"), key);
    }
    assert.match(text, /^DATABASE_URL=postgres:\/\/postgres:postgrespassword@localhost:5432\/backend_db$/m);
});
