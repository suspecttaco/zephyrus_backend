import { test } from "node:test";
import assert from "node:assert/strict";
import {
    assertLocalDatabaseHost,
    databaseNameForFile,
    databaseUrlForFile,
    prunableDatabases,
    slugOf,
} from "./support/test-database-name.js";
import { prune } from "../scripts/db-test-prune.js";
import type { PruneClient } from "../scripts/db-test-prune.js";
import { resolveTestDatabase } from "./integration/postgres-test-support.js";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[a-z0-9_]+_test$/;
const LIMIT = 63;

void test("R4: el nombre de la base se deriva del archivo y cumple el patron de bases de prueba", () => {
    assert.equal(databaseNameForFile("tests/integration/Cache-Redis.itest.ts"), "backend_cache_redis_test");
    assert.match(databaseNameForFile("/abs/path/e2e-postgres.itest.ts"), NAME);
});

void test("R4: dos archivos distintos nunca comparten base y el mismo archivo siempre da la misma", () => {
    const dir = join(import.meta.dirname, "integration");
    const files = readdirSync(dir).filter((name) => name.endsWith(".itest.ts"));
    assert.ok(files.length > 50);
    const names = files.map((file) => databaseNameForFile(file));
    assert.equal(new Set(names).size, files.length);
    assert.deepEqual(
        names,
        files.map((file) => databaseNameForFile(file)),
    );
});

void test("R4: un nombre largo se trunca con hash y la base de referencia tambien cabe en 63 caracteres", () => {
    const long = `tests/integration/${"a-very-long-file-name-".repeat(6)}one.itest.ts`;
    const other = `tests/integration/${"a-very-long-file-name-".repeat(6)}two.itest.ts`;
    for (const file of [long, other]) {
        const name = databaseNameForFile(file);
        assert.match(name, NAME);
        assert.ok(name.length <= LIMIT, name);
        const target = resolveTestDatabase({
            TEST_DATABASE_URL: databaseUrlForFile(file, "postgres://u:p@h:5432/x_test"),
        });
        assert.equal(target.database, name);
        assert.match(target.referenceDatabase, NAME);
        assert.ok(target.referenceDatabase.length <= LIMIT, target.referenceDatabase);
    }
    assert.notEqual(databaseNameForFile(long), databaseNameForFile(other));
    assert.ok(slugOf(long).length <= 46);
});

void test("R4: la URL conserva servidor y credenciales y solo cambia el nombre de la base", () => {
    assert.equal(
        databaseUrlForFile("tests/integration/rbac.itest.ts", "postgres://u:p@h:6543/backend_db_test"),
        "postgres://u:p@h:6543/backend_rbac_test",
    );
});

const FILES = ["tests/integration/rbac.itest.ts", "tests/integration/cache-redis.itest.ts"];
const EXISTING = [
    "backend_db_test",
    "backend_db_ref_test",
    "backend_db",
    "backend_perf",
    "zephyrus_front",
    "postgres",
    "backend_rbac_test",
    "backend_rbac_ref_test",
    "backend_cache_redis_test",
    "backend_ajena_test",
    "backend_x; drop_test",
];

void test("R4: la poda solo alcanza las bases derivadas de los archivos de prueba y su referencia, nunca otras", () => {
    assert.deepEqual(prunableDatabases(EXISTING, FILES), [
        "backend_rbac_test",
        "backend_rbac_ref_test",
        "backend_cache_redis_test",
    ]);
    assert.deepEqual(prunableDatabases(EXISTING, []), []);
});

void test("R4: ni las dos bases fijas ni una base ajena con el patron se podan aunque un archivo se llame db", () => {
    const files = ["tests/integration/db.itest.ts", ...FILES];
    const doomed = prunableDatabases(EXISTING, files);
    assert.ok(!doomed.includes("backend_db_test"));
    assert.ok(!doomed.includes("backend_db_ref_test"));
    assert.ok(!doomed.includes("backend_ajena_test"));
    assert.ok(!doomed.includes("backend_perf"));
});

void test("R4: la poda solo acepta localhost o 127.0.0.1", () => {
    assertLocalDatabaseHost("postgres://u:p@localhost:5432/postgres");
    assertLocalDatabaseHost("postgres://u:p@127.0.0.1:5432/postgres");
    assert.throws(() => {
        assertLocalDatabaseHost("postgres://u:p@db.example.com:5432/postgres");
    }, /localhost or 127\.0\.0\.1/);
});

class FakeClient implements PruneClient {
    readonly statements: string[] = [];
    constructor(
        private readonly names: readonly string[],
        private readonly busy: ReadonlySet<string> = new Set(),
    ) {}

    query(sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
        this.statements.push(sql);
        if (sql.startsWith("SELECT datname")) return Promise.resolve(this.names.map((datname) => ({ datname })));
        if (sql.includes("pg_stat_activity"))
            return Promise.resolve([{ total: this.busy.has(String(params[0])) ? 2 : 0 }]);
        return Promise.resolve([]);
    }
}

void test("R4: sin --yes la poda solo informa y no ejecuta ningun DROP", async () => {
    const client = new FakeClient(EXISTING);
    const report = await prune(client, FILES, false, () => undefined);
    assert.equal(report.candidates.length, 3);
    assert.deepEqual(report.dropped, []);
    assert.ok(client.statements.every((statement) => !statement.startsWith("DROP")));
});

void test("R4: con --yes borra sin FORCE el conjunto derivado y omite las bases con conexiones activas", async () => {
    const client = new FakeClient(EXISTING, new Set(["backend_rbac_test"]));
    const report = await prune(client, FILES, true, () => undefined);
    assert.deepEqual(report.dropped, ["backend_rbac_ref_test", "backend_cache_redis_test"]);
    assert.deepEqual(report.skipped, ["backend_rbac_test"]);
    const drops = client.statements.filter((statement) => statement.startsWith("DROP"));
    assert.equal(drops.length, 2);
    assert.ok(drops.every((statement) => !/FORCE/i.test(statement)));
    assert.ok(drops.every((statement) => !/backend_db|backend_ajena|backend_perf/.test(statement)));
});
