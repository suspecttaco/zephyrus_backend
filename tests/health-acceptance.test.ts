import { test } from "node:test";
import assert from "node:assert/strict";
import type { HealthProbes } from "../src/application/service-health.js";
import { captureConsole } from "./support/auth-support.js";
import { createMemoryRepositories, readJson, startTestAppWith } from "./helpers.js";

const SENTINEL = "postgres://admin:DBSECRETSENTINEL@db.internal:5432/finanzas";
const SERVICE_KEYS = ["database", "redis", "cache", "queue", "compute"];

async function health(probes: HealthProbes | undefined) {
    const app = await startTestAppWith(createMemoryRepositories(), { health: probes, requestLogging: false });
    try {
        const before = Date.now();
        const response = await fetch(`${app.baseURL}/api/v1/health`);
        const body = await readJson(response);
        return { response, body, before, after: Date.now() };
    } finally {
        await app.close();
    }
}

void test("R1: sin token, 200 JSON no-store con status ok, timestamp ISO reciente y claves de services en orden", async () => {
    const { response, body, before, after } = await health({ database: () => Promise.resolve() });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(body.status, "ok");
    const stamp = String(body.timestamp);
    assert.match(stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(new Date(stamp).toISOString(), stamp);
    assert.ok(Date.parse(stamp) >= before - 5000 && Date.parse(stamp) <= after + 5000);
    assert.deepEqual(Object.keys(body), ["status", "timestamp", "services", "queue", "compute"]);
    assert.deepEqual(Object.keys(body.services as object), SERVICE_KEYS);
});

void test("R1: services.database es up cuando el sondeo responde", async () => {
    const { body } = await health({ database: () => Promise.resolve() });
    assert.equal((body.services as Record<string, string>).database, "up");
});

void test("R1: services.database es down si el sondeo rechaza, con 200 y sin filtrar el mensaje", async () => {
    const { response, body } = await health({ database: () => Promise.reject(new Error(SENTINEL)) });
    assert.equal(response.status, 200);
    assert.equal(body.status, "degraded");
    assert.equal((body.services as Record<string, string>).database, "down");
    const everything = JSON.stringify(body) + JSON.stringify([...response.headers]);
    assert.ok(!everything.includes("DBSECRETSENTINEL"));
    assert.ok(!everything.includes("db.internal"));
});

void test("R1: services.database es down si el sondeo no responde, dentro del tope de 300 ms mas margen", async () => {
    const started = Date.now();
    const { response, body } = await health({ database: () => new Promise<void>(() => undefined) });
    assert.equal(response.status, 200);
    assert.equal((body.services as Record<string, string>).database, "down");
    assert.ok(Date.now() - started < 2000);
});

void test("R1: services.database es disabled sin sondeo (memoria)", async () => {
    const { response, body } = await health(undefined);
    assert.equal(response.status, 200);
    assert.equal((body.services as Record<string, string>).database, "disabled");
});

void test("R1: POST, PUT y DELETE responden 405 con Allow: GET, HEAD", async () => {
    const app = await startTestAppWith(createMemoryRepositories(), { requestLogging: false });
    try {
        for (const method of ["POST", "PUT", "DELETE"]) {
            const response = await fetch(`${app.baseURL}/api/v1/health`, { method });
            assert.equal(response.status, 405, method);
            assert.equal(response.headers.get("allow"), "GET, HEAD");
        }
    } finally {
        await app.close();
    }
});

void test("R10: status es degraded solo con la base caída, con la base up o disabled y Redis up o down", async () => {
    const up = (): Promise<void> => Promise.resolve();
    const failing = (): Promise<void> => Promise.reject(new Error(SENTINEL));
    const cases: [string, HealthProbes | undefined, string][] = [
        ["base up, redis up", { database: up, redis: up }, "ok"],
        ["base up, redis down", { database: up, redis: failing }, "ok"],
        ["base down, redis up", { database: failing, redis: up }, "degraded"],
        ["base down, redis down", { database: failing, redis: failing }, "degraded"],
        ["base disabled, redis down", { redis: failing }, "ok"],
        ["base disabled, redis up", { redis: up }, "ok"],
        ["sin sondeos", undefined, "ok"],
    ];
    for (const [name, probes, expected] of cases) {
        const { response, body } = await health(probes);
        assert.equal(response.status, 200, name);
        assert.equal(body.status, expected, name);
    }
});

void test("R11: health_database_down y health_database_recovered salen una vez por cambio de estado", async () => {
    let databaseUp = true;
    const app = await startTestAppWith(createMemoryRepositories(), {
        health: { database: () => (databaseUp ? Promise.resolve() : Promise.reject(new Error(SENTINEL))) },
        requestLogging: false,
    });
    const capture = captureConsole();
    try {
        for (const next of [true, true, false, false, false, true, true, false]) {
            databaseUp = next;
            await fetch(`${app.baseURL}/api/v1/health`);
        }
    } finally {
        capture.restore();
        await app.close();
    }
    const events = capture
        .output()
        .split("\n")
        .map((line) => JSON.parse(line) as { level: string; event: string });
    assert.deepEqual(
        events.map((entry) => [entry.level, entry.event]),
        [
            ["warn", "health_database_down"],
            ["info", "health_database_recovered"],
            ["warn", "health_database_down"],
        ],
    );
    assert.ok(!capture.output().includes("DBSECRETSENTINEL"));
});
