import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnTs } from "./support/process-helpers.js";
import { liveCall, liveHousehold } from "./support/live-api.js";

const JWT_SECRET = "queue-jwt-secret-0123456789-abcdefghijkl";
const SENTINEL = "VALUESENTINEL";

function startServer(env: Record<string, string> = {}) {
    return spawnTs("src/server.ts", [], { JWT_SECRET, PORT: "0", ...env });
}

async function health(output: RegExpExecArray): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`http://127.0.0.1:${output[1]}/api/v1/health`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const LISTENING = /"event":"server_started".*"port":(\d+)/;

void test("R10 R8: sin Redis el servidor usa el doble en memoria, informa degraded y arranca el worker embebido", async () => {
    const server = startServer();
    const { status, body } = await health(await server.waitForOutput(LISTENING));
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body), ["status", "timestamp", "services", "queue", "compute"]);
    assert.deepEqual(Object.keys(body.services as object), ["database", "redis", "cache", "queue", "compute"]);
    assert.equal((body.services as { queue: string }).queue, "degraded");
    assert.deepEqual(body.queue, {
        driver: "memory",
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        deadLettered: 0,
        workers: 1,
    });
    server.child.kill("SIGTERM");
    const result = await server.exited;
    assert.equal(result.code, 0);
    assert.ok(result.stdout.includes('"event":"server_stopping"'));
    assert.ok(result.stdout.includes('"event":"server_closed"'));
});

void test("R8: QUEUE_EMBEDDED_WORKER=0 no arranca el worker del servidor", async () => {
    const server = startServer({ QUEUE_EMBEDDED_WORKER: "0" });
    const { body } = await health(await server.waitForOutput(LISTENING));
    assert.equal((body.queue as { workers: number }).workers, 0);
    server.child.kill("SIGTERM");
    assert.equal((await server.exited).code, 0);
});

void test("R7: una variable QUEUE_ invalida aborta con codigo 1 nombrandola sin repetir el valor", async () => {
    for (const [name, value] of [
        ["QUEUE_CONCURRENCY", SENTINEL],
        ["QUEUE_NAME", SENTINEL],
        ["QUEUE_DRIVER", SENTINEL],
    ] as const) {
        const result = await startServer({ [name]: value }).exited;
        assert.equal(result.code, 1);
        assert.ok(result.stderr.includes(name), result.stderr);
        assert.ok(!result.stdout.includes(SENTINEL) && !result.stderr.includes(SENTINEL));
        assert.ok(!result.stdout.includes("server_started"));
    }
});

void test("R7: QUEUE_DRIVER=redis sin REDIS_URL aborta con codigo 1", async () => {
    const result = await startServer({ QUEUE_DRIVER: "redis" }).exited;
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes("QUEUE_DRIVER"));
});

void test("R8: el worker independiente se niega a arrancar con el driver memory", async () => {
    const envs: Record<string, string>[] = [{}, { QUEUE_DRIVER: "memory", REDIS_URL: "redis://127.0.0.1:1" }];
    for (const env of envs) {
        const result = await spawnTs("src/worker.ts", [], env).exited;
        assert.equal(result.code, 1);
        assert.ok(result.stderr.includes("memory"), result.stderr);
        assert.ok(!result.stdout.includes("worker_started"));
    }
});

void test("R7: el worker independiente aborta con una configuracion invalida sin repetir el valor", async () => {
    const result = await spawnTs("src/worker.ts", [], { QUEUE_CONCURRENCY: SENTINEL }).exited;
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes("QUEUE_CONCURRENCY"));
    assert.ok(!result.stderr.includes(SENTINEL));
});

void test("R15: una variable NOTIFICATIONS_ invalida aborta el servidor con codigo 1 antes de abrir la base, sin repetir el valor", async () => {
    for (const name of [
        "NOTIFICATIONS_RECONCILE_INTERVAL_MS",
        "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
        "NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
        "NOTIFICATIONS_RECONCILE_BATCH",
    ]) {
        const result = await startServer({
            [name]: SENTINEL,
            PERSISTENCE_DRIVER: "postgres",
            DATABASE_URL: "postgres://u:p@127.0.0.1:1/x",
        }).exited;
        assert.equal(result.code, 1);
        assert.ok(result.stderr.includes(name), result.stderr);
        assert.ok(!result.stdout.includes(SENTINEL) && !result.stderr.includes(SENTINEL));
        assert.ok(!result.stdout.includes("server_started"));
        assert.ok(!result.stderr.includes("database unreachable"), "la configuracion se valida antes de abrir la base");
    }
});

void test("R15: una gracia que no es menor que la ventana aborta el servidor", async () => {
    const result = await startServer({
        NOTIFICATIONS_RECONCILE_GRACE_SECONDS: "3600",
        NOTIFICATIONS_RECONCILE_WINDOW_HOURS: "1",
    }).exited;
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes("NOTIFICATIONS_RECONCILE_GRACE_SECONDS"));
});

void test("R8: el worker independiente se niega a arrancar con persistencia en memoria aunque la cola sea Redis", async () => {
    const result = await spawnTs("src/worker.ts", [], { REDIS_URL: "redis://127.0.0.1:1" }).exited;
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PERSISTENCE_DRIVER/);
    assert.match(result.stderr, /memory/);
    assert.ok(!result.stdout.includes("worker_started"));
});

void test("R15: el worker independiente valida NOTIFICATIONS_ antes de abrir la base", async () => {
    const result = await spawnTs("src/worker.ts", [], {
        REDIS_URL: "redis://127.0.0.1:1",
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: "postgres://u:p@127.0.0.1:1/x",
        NOTIFICATIONS_RECONCILE_BATCH: SENTINEL,
    }).exited;
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes("NOTIFICATIONS_RECONCILE_BATCH"), result.stderr);
    assert.ok(!result.stderr.includes(SENTINEL));
    assert.ok(!result.stderr.includes("database"), result.stderr);
});

void test("R8: con cola en memoria y worker embebido una transicion real llega a la bandeja del otro usuario en el mismo proceso", async () => {
    const server = startServer();
    const [, port] = await server.waitForOutput(LISTENING);
    const base = `http://127.0.0.1:${port}`;
    try {
        const house = await liveHousehold(base);
        const id = await house.createSettlement();
        const [created] = await house.waitForInbox(house.beto, 1);
        assert.equal(created.type, "SETTLEMENT_CREATED");
        assert.deepEqual(await house.inbox(house.ana), []);
        const notified = await liveCall(base, "PATCH", `/api/v1/liquidaciones/${id}/notificada`, house.ana.token);
        assert.equal(notified.status, 200);
        const items = await house.waitForInbox(house.beto, 2);
        assert.deepEqual(
            items.map((item) => item.type),
            ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
        );
        assert.equal(
            (await liveCall(base, "GET", "/api/v1/notificaciones/unread-count", house.beto.token)).body.unreadCount,
            2,
        );
    } finally {
        server.child.kill("SIGTERM");
    }
    const result = await server.exited;
    assert.equal(result.code, 0);
    assert.ok(!result.stderr.includes("enqueue failed"), result.stderr);
});
