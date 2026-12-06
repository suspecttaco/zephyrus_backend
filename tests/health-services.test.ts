import { test } from "node:test";
import assert from "node:assert/strict";
import type { HealthProbes } from "../src/application/service-health.js";
import { createMemoryRepositories, readJson, startTestAppWith } from "./helpers.js";

const up = (): Promise<void> => Promise.resolve();
const never = (): Promise<void> => new Promise<void>(() => undefined);

async function withHealth(health: HealthProbes | undefined, body: (baseURL: string) => Promise<void>): Promise<void> {
    const app = await startTestAppWith(createMemoryRepositories(), { health, requestLogging: false });
    try {
        await body(app.baseURL);
    } finally {
        await app.close();
    }
}

async function getHealth(baseURL: string) {
    const response = await fetch(`${baseURL}/api/v1/health`);
    return { response, body: await readJson(response) };
}

void test("health reporta up en ambos servicios cuando los sondeos responden", async () => {
    await withHealth({ database: up, redis: up }, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(body), ["status", "timestamp", "services", "queue", "compute"]);
        assert.equal(body.status, "ok");
        assert.deepEqual(body.services, {
            database: "up",
            redis: "up",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        });
        assert.deepEqual(Object.keys(body.services as object), ["database", "redis", "cache", "queue", "compute"]);
    });
});

void test("health sigue en 200 con redis caído y no filtra el error del sondeo", async () => {
    const sentinel = "redis://user:SECRETSENTINEL@cache.internal:6379";
    await withHealth({ database: up, redis: () => Promise.reject(new Error(sentinel)) }, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.deepEqual(body.services, {
            database: "up",
            redis: "down",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        });
        const serialized = JSON.stringify(body) + JSON.stringify([...response.headers]);
        assert.ok(!serialized.includes("SECRETSENTINEL"));
        assert.ok(!serialized.includes("cache.internal"));
    });
});

void test("health marca disabled los servicios sin sondeo y mantiene HEAD y 405", async () => {
    await withHealth(undefined, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.deepEqual(body.services, {
            database: "disabled",
            redis: "disabled",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        });
        assert.equal((await fetch(`${baseURL}/api/v1/health`, { method: "HEAD" })).status, 200);
        const post = await fetch(`${baseURL}/api/v1/health`, { method: "POST" });
        assert.equal(post.status, 405);
        assert.equal(post.headers.get("allow"), "GET, HEAD");
    });
});

void test("un sondeo colgado responde 200 con down al agotar el tope", async () => {
    await withHealth({ database: never, redis: never }, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.deepEqual(body.services, {
            database: "down",
            redis: "down",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        });
    });
});

void test("health informa los cuatro estados de la caché con 200 y status ok", async () => {
    const cases: [HealthProbes, string][] = [
        [{ database: up, redis: up, cache: () => "up" }, "up"],
        [{ database: up, cache: () => "degraded" }, "degraded"],
        [{ database: up, redis: () => Promise.reject(new Error("down")), cache: () => "degraded" }, "degraded"],
        [{ database: up, redis: up, cache: () => "disabled" }, "disabled"],
    ];
    for (const [probes, expected] of cases) {
        await withHealth(probes, async (baseURL) => {
            const { response, body } = await getHealth(baseURL);
            assert.equal(response.status, 200);
            assert.equal(body.status, "ok");
            assert.equal((body.services as { cache: string }).cache, expected);
        });
    }
});

const snapshot = { waiting: 1, active: 0, delayed: 2, failed: 0, deadLettered: 3, workers: 1 };

void test("R10: health incluye services.queue y el bloque queue con contadores en up y degraded", async () => {
    for (const [driver, state] of [
        ["redis", "up"],
        ["memory", "degraded"],
    ] as const) {
        await withHealth({ queue: () => Promise.resolve({ driver, ...snapshot }) }, async (baseURL) => {
            const { response, body } = await getHealth(baseURL);
            assert.equal(response.status, 200);
            assert.equal((body.services as { queue: string }).queue, state);
            assert.deepEqual(body.queue, { driver, ...snapshot });
        });
    }
});

void test("R10: con la cola caída health responde 200, queue null y no filtra el error", async () => {
    const sentinel = "redis://user:SECRETSENTINEL@queue.internal:6379";
    await withHealth({ queue: () => Promise.reject(new Error(sentinel)) }, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.equal((body.services as { queue: string }).queue, "down");
        assert.equal(body.queue, null);
        const serialized = JSON.stringify(body);
        assert.ok(!serialized.includes("SECRETSENTINEL") && !serialized.includes("queue.internal"));
    });
    await withHealth({ queue: () => new Promise(() => undefined) }, async (baseURL) => {
        const { body } = await getHealth(baseURL);
        assert.equal((body.services as { queue: string }).queue, "down");
        assert.equal(body.queue, null);
    });
});

void test("R13: health incluye services.compute y el bloque compute sin cambiar status", async () => {
    const stats = {
        driver: "workerpool",
        totalWorkers: 2,
        busyWorkers: 0,
        idleWorkers: 2,
        pendingTasks: 0,
        activeTasks: 0,
    } as const;
    await withHealth({ compute: () => stats }, async (baseURL) => {
        const { response, body } = await getHealth(baseURL);
        assert.equal(response.status, 200);
        assert.equal(body.status, "ok");
        assert.equal((body.services as { compute: string }).compute, "up");
        assert.deepEqual(body.compute, stats);
    });
    await withHealth({ compute: () => ({ ...stats, driver: "inline" }) }, async (baseURL) => {
        const { body } = await getHealth(baseURL);
        assert.equal((body.services as { compute: string }).compute, "degraded");
    });
    await withHealth(undefined, async (baseURL) => {
        const { body } = await getHealth(baseURL);
        assert.equal((body.services as { compute: string }).compute, "disabled");
        assert.equal(body.compute, null);
    });
});
