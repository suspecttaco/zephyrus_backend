import { test } from "node:test";
import assert from "node:assert/strict";
import { QueueUnavailableError, type EnqueueReceipt } from "../src/application/job-queue.js";
import { SettlementStatus } from "../src/domain/enums.js";
import type { InMemoryJobQueue } from "../src/infrastructure/queue/memory-job-queue.js";
import { rows } from "./support/entities-support.js";
import { startNotificationsApp } from "./support/notifications-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const SECRET_NOTE = "SECRETNOTE";

function broken(behavior: () => Promise<EnqueueReceipt>): (inner: InMemoryJobQueue) => InMemoryJobQueue {
    return (inner) => Object.assign(Object.create(inner) as InMemoryJobQueue, { enqueue: behavior });
}

// Plazo de encolado largo frente al límite de la prueba: si la transición esperara a la cola, vencería el límite y no el plazo.
const LONG_ENQUEUE_TIMEOUT_MS = 3000;
const NON_BLOCKING_LIMIT_MS = 2000;

async function transition(queue: (inner: InMemoryJobQueue) => InMemoryJobQueue, enqueueTimeoutMs?: number) {
    const logs: [string, unknown][] = [];
    const app = await startNotificationsApp({
        queue,
        enqueueTimeoutMs,
        log: (name, error) => logs.push([name, error]),
    });
    try {
        const world = await settlementWorld(app);
        const id = await world.create();
        const reply = await world.patch(world.carla, id, SettlementStatus.NOTIFIED, { notes: SECRET_NOTE });
        const stored = await app.repos.settlementRepository.findById(id);
        return { reply, logs, stored };
    } finally {
        await app.close();
    }
}

void test(
    "R6: con una cola que nunca resuelve la transicion responde 200 sin esperar al plazo de encolado",
    { timeout: NON_BLOCKING_LIMIT_MS },
    async () => {
        const { reply, stored } = await transition(
            broken(() => new Promise<EnqueueReceipt>(() => undefined)),
            LONG_ENQUEUE_TIMEOUT_MS,
        );
        assert.equal(reply.status, 200);
        assert.equal(stored?.status, SettlementStatus.NOTIFIED);
    },
);

void test("R6: con una cola colgada el plazo vencido deja el registro sin datos del trabajo", async () => {
    const { logs } = await (async () => {
        const result = await transition(broken(() => new Promise<EnqueueReceipt>(() => undefined)));
        await new Promise((resolve) => setTimeout(resolve, 700));
        return result;
    })();
    assert.ok(logs.length >= 1);
    for (const [name, error] of logs) {
        assert.equal(name, "notification.settlement");
        assert.ok(error instanceof Error);
        assert.ok(!JSON.stringify(logs).includes(SECRET_NOTE));
    }
});

void test("R6: con una cola que lanza la respuesta es la del caso de uso y el fallo queda registrado", async () => {
    const { reply, logs, stored } = await transition(broken(() => Promise.reject(new QueueUnavailableError())));
    assert.equal(reply.status, 200);
    assert.equal(reply.body.status, SettlementStatus.NOTIFIED);
    assert.equal(stored?.status, SettlementStatus.NOTIFIED);
    assert.ok(logs.length >= 2, "creacion y transicion intentaron encolar");
    assert.ok(
        logs.every(([name, error]) => name === "notification.settlement" && error instanceof QueueUnavailableError),
    );
});

void test("R6: crear y saldar tampoco esperan a una cola colgada", { timeout: NON_BLOCKING_LIMIT_MS }, async () => {
    const app = await startNotificationsApp({
        queue: broken(() => new Promise<EnqueueReceipt>(() => undefined)),
        enqueueTimeoutMs: LONG_ENQUEUE_TIMEOUT_MS,
    });
    try {
        const world = await settlementWorld(app);
        const created = await app.call("POST", "/api/v1/liquidaciones", world.ana, {
            groupId: world.group.id,
            fromUserId: world.beto.user.id,
            toUserId: world.carla.user.id,
            amountInCents: 40,
        });
        const settled = await app.call("POST", "/api/v1/liquidaciones/saldar", world.beto, {
            groupId: world.group.id,
            fromUserId: world.beto.user.id,
            toUserId: world.carla.user.id,
            amountInCents: 40,
        });
        assert.equal(created.status, 201);
        assert.equal(settled.status, 201);
    } finally {
        await app.close();
    }
});

void test("R6: con la cola en memoria y el worker la notificacion aparece de extremo a extremo", async () => {
    const app = await startNotificationsApp();
    try {
        const world = await settlementWorld(app);
        const id = await world.create();
        await world.patch(world.carla, id, SettlementStatus.NOTIFIED);
        await app.settle();
        const reply = await app.call("GET", "/api/v1/notificaciones", world.beto);
        assert.deepEqual(
            rows(reply.body).map((item) => item.type),
            ["SETTLEMENT_NOTIFIED", "SETTLEMENT_CREATED"],
        );
    } finally {
        await app.close();
    }
});
