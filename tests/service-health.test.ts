import { test } from "node:test";
import assert from "node:assert/strict";
import { checkServices, HEALTH_PROBE_TIMEOUT_MS } from "../src/application/service-health.js";

const never = (): Promise<void> => new Promise<void>(() => undefined);

void test("un sondeo ausente se reporta disabled sin invocar nada", async () => {
    assert.deepEqual(await checkServices({}), {
        services: {
            database: "disabled",
            redis: "disabled",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        },
        queue: null,
        compute: null,
    });
});

void test("un sondeo que resuelve es up y uno que rechaza es down", async () => {
    const result = await checkServices({
        database: () => Promise.resolve(),
        redis: () => Promise.reject(new Error("redis://u:SECRETSENTINEL@h")),
    });
    assert.deepEqual(result.services, {
        database: "up",
        redis: "down",
        cache: "disabled",
        queue: "disabled",
        compute: "disabled",
    });
});

void test("el sondeo de caché se evalúa de forma síncrona y se pasa tal cual", async () => {
    assert.equal((await checkServices({ cache: () => "up" })).services.cache, "up");
    assert.equal((await checkServices({ cache: () => "degraded" })).services.cache, "degraded");
    assert.equal((await checkServices({ cache: () => "disabled" })).services.cache, "disabled");
});

void test("un sondeo colgado produce down al agotar el tope", async () => {
    const result = await checkServices({ database: never }, { timeoutMs: 60 });
    assert.equal(result.services.database, "down");
});

void test("dos sondeos colgados corren en paralelo y tardan un solo tope", async () => {
    let started = 0;
    const hanging = (): Promise<void> => {
        started += 1;
        return never();
    };
    const pending = checkServices({ database: hanging, redis: hanging }, { timeoutMs: 150 });
    assert.equal(started, 2, "ambos sondeos arrancan en el mismo turno");
    const result = await pending;
    assert.deepEqual(result.services, {
        database: "down",
        redis: "down",
        cache: "disabled",
        queue: "disabled",
        compute: "disabled",
    });
});

void test("el tope por defecto es de 300 ms", () => {
    assert.equal(HEALTH_PROBE_TIMEOUT_MS, 300);
});

void test("el rechazo tardío de un sondeo expirado no produce unhandledRejection", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
        const late = (): Promise<void> =>
            new Promise<void>((_, reject) => {
                setTimeout(() => {
                    reject(new Error("late"));
                }, 80);
            });
        const result = await checkServices({ redis: late }, { timeoutMs: 20 });
        assert.equal(result.services.redis, "down");
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.deepEqual(unhandled, []);
    } finally {
        process.off("unhandledRejection", listener);
    }
});

const snapshot = { waiting: 1, active: 2, delayed: 3, failed: 4, deadLettered: 5, workers: 6 };

void test("R10: el sondeo de la cola da up con redis, degraded con memory y down si expira o rechaza", async () => {
    const redis = await checkServices({ queue: () => Promise.resolve({ driver: "redis", ...snapshot }) });
    assert.equal(redis.services.queue, "up");
    assert.deepEqual(redis.queue, { driver: "redis", ...snapshot });
    const memory = await checkServices({ queue: () => Promise.resolve({ driver: "memory", ...snapshot }) });
    assert.equal(memory.services.queue, "degraded");
    assert.equal(memory.queue?.driver, "memory");
    const rejected = await checkServices({ queue: () => Promise.reject(new Error("redis://u:SECRETSENTINEL@h")) });
    assert.deepEqual([rejected.services.queue, rejected.queue], ["down", null]);
    const hung = await checkServices({ queue: () => new Promise(() => undefined) }, { timeoutMs: 40 });
    assert.deepEqual([hung.services.queue, hung.queue], ["down", null]);
});

void test("R10: el bloque queue solo expone la lista blanca de campos", async () => {
    const leaky = { driver: "redis", ...snapshot, url: "redis://h", jobNames: ["x"] } as const;
    const result = await checkServices({ queue: () => Promise.resolve(leaky) });
    assert.deepEqual(Object.keys(result.queue ?? {}), [
        "driver",
        "waiting",
        "active",
        "delayed",
        "failed",
        "deadLettered",
        "workers",
    ]);
});

const poolStats = {
    driver: "workerpool",
    totalWorkers: 2,
    busyWorkers: 1,
    idleWorkers: 1,
    pendingTasks: 3,
    activeTasks: 1,
} as const;

void test("R13: el sondeo de cómputo es up con workerpool, degraded con inline y disabled sin sondeo", async () => {
    const threaded = await checkServices({ compute: () => poolStats });
    assert.equal(threaded.services.compute, "up");
    assert.deepEqual(threaded.compute, poolStats);
    const inline = await checkServices({ compute: () => ({ ...poolStats, driver: "inline" }) });
    assert.equal(inline.services.compute, "degraded");
    assert.equal((await checkServices({})).compute, null);
});

void test("R13: el bloque compute usa lista blanca y un sondeo que lanza no rompe el reporte", async () => {
    const leaky = { ...poolStats, taskName: "diagnostic.fail", payload: "SECRETSENTINEL" };
    const report = await checkServices({ compute: () => leaky });
    assert.deepEqual(Object.keys(report.compute ?? {}).sort(), [
        "activeTasks",
        "busyWorkers",
        "driver",
        "idleWorkers",
        "pendingTasks",
        "totalWorkers",
    ]);
    const failing = await checkServices({
        compute: () => {
            throw new Error("SECRETSENTINEL");
        },
    });
    assert.equal(failing.services.compute, "degraded");
    assert.equal(failing.compute, null);
    assert.ok(!JSON.stringify(failing).includes("SECRETSENTINEL"));
});
