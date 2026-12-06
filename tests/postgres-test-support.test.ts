import { test } from "node:test";
import assert from "node:assert/strict";
import {
    DEFAULT_TEST_DATABASE_URL,
    assertTestDatabaseName,
    resolveTestDatabase,
} from "./integration/postgres-test-support.js";

void test("solo se aceptan bases de datos que terminan en _test", () => {
    assert.equal(assertTestDatabaseName("backend_db_test"), "backend_db_test");
    for (const name of [
        "backend_db",
        "postgres",
        "test",
        "backend_db_test_",
        "Backend_test",
        "a-b_test",
        "x_test; DROP",
        "",
    ]) {
        assert.throws(() => assertTestDatabaseName(name), /_test/, name);
    }
});

void test("la URL por defecto apunta a backend_db_test y nunca a DATABASE_URL", () => {
    const target = resolveTestDatabase({ DATABASE_URL: "postgres://u:p@h:5432/backend_db" });
    assert.equal(target.url, DEFAULT_TEST_DATABASE_URL);
    assert.equal(target.database, "backend_db_test");
    assert.match(target.maintenanceUrl, /\/postgres$/);
});

void test("TEST_DATABASE_URL hacia una base sin sufijo _test se rechaza", () => {
    assert.throws(() => resolveTestDatabase({ TEST_DATABASE_URL: "postgres://u:p@h:5432/backend_db" }), /_test/);
});

void test("la base de referencia de backend_db_test es backend_db_ref_test y pasa la validación _test", () => {
    const target = resolveTestDatabase({});
    assert.equal(target.referenceDatabase, "backend_db_ref_test");
    assert.equal(assertTestDatabaseName(target.referenceDatabase), "backend_db_ref_test");
    assert.match(target.referenceUrl, /\/backend_db_ref_test$/);
    assert.notEqual(target.referenceDatabase, target.database);
});

void test("la referencia de otra base de pruebas conserva el servidor y cambia solo el nombre", () => {
    const target = resolveTestDatabase({ TEST_DATABASE_URL: "postgres://u:p@h:6543/other_test" });
    assert.equal(target.referenceUrl, "postgres://u:p@h:6543/other_ref_test");
});
