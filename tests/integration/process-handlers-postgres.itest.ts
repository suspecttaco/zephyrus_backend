import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { spawnTs } from "../support/process-helpers.js";
import { openTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

const APPLICATION_NAME = "zephyrus-process-handlers";
const SECRET = "SECRETSENTINEL";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function connections(): Promise<number> {
    const rows = await dataSource.query<{ total: string }[]>(
        "SELECT count(*) AS total FROM pg_stat_activity WHERE application_name = $1",
        [APPLICATION_NAME],
    );
    return Number(rows[0].total);
}

async function runChild(mode: "reject" | "throw") {
    const child = spawnTs("tests/support/process-handlers-child.ts", [mode], {
        DATABASE_URL: resolveTestDatabase().url,
    });
    try {
        await child.waitForOutput(/ready/);
        assert.ok((await connections()) > 0, "el hijo abrio su conexion antes de fallar");
        return await child.exited;
    } finally {
        child.child.kill("SIGKILL");
    }
}

async function waitForNoConnections(): Promise<void> {
    for (let attempt = 0; attempt < 80; attempt += 1) {
        if ((await connections()) === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail("pool connections remain");
}

void test("R8: un rechazo no manejado deja una linea JSON sin pila, cierra la base y sale con 1", async () => {
    const result = await runChild("reject");
    assert.equal(result.code, 1);
    const lines = result.stderr.split("\n").filter((line) => line.startsWith("{"));
    const failure = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((entry) => entry.event === "process_unhandled_rejection");
    assert.ok(failure, result.stderr);
    assert.equal(failure.level, "error");
    assert.equal(failure.errorName, "Error");
    assert.ok(!result.stderr.includes(SECRET));
    assert.ok(!/\n\s+at /.test(result.stderr.replace(/\(node:\d+\)[^\n]*\n/g, "")));
    assert.match(result.stdout, /"event":"server_stopping"/);
    await waitForNoConnections();
});

void test("R8: una excepcion no capturada usa su propio evento, cierra la base y sale con 1", async () => {
    const result = await runChild("throw");
    assert.equal(result.code, 1);
    const entries = result.stderr
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const failure = entries.find((entry) => entry.event === "process_uncaught_exception");
    assert.deepEqual([failure?.errorName, failure?.message], ["TypeError", "boom"]);
    await waitForNoConnections();
});
