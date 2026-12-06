import { test } from "node:test";
import assert from "node:assert/strict";
import { serverShutdownSteps, workerShutdownSteps } from "../src/infrastructure/shutdown-steps.js";

function recorder() {
    const order: string[] = [];
    const stoppable = (name: string) => ({
        stop: () => {
            order.push(name);
            return Promise.resolve();
        },
    });
    const closable = (name: string) => ({
        close: () => {
            order.push(name);
            return Promise.resolve();
        },
    });
    return { order, stoppable, closable };
}

void test("R8: el servidor cierra tiempo real, http, proyeccion, reconciliador, worker, computo, cola, redis y persistencia en ese orden", async () => {
    const { order, stoppable, closable } = recorder();
    const steps = serverShutdownSteps({
        closeHttp: () => {
            order.push("http");
            return Promise.resolve();
        },
        realtime: closable("realtime"),
        projections: stoppable("projections"),
        background: stoppable("reconciler"),
        worker: stoppable("worker"),
        compute: closable("compute"),
        queue: closable("queue"),
        redis: closable("redis"),
        persistence: closable("persistence"),
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order, [
        "realtime",
        "http",
        "projections",
        "reconciler",
        "worker",
        "compute",
        "queue",
        "redis",
        "persistence",
    ]);
    assert.deepEqual(
        steps.map((step) => step.name),
        [
            "realtime",
            "http server",
            "projections",
            "notification reconciler",
            "worker",
            "compute pool",
            "queue",
            "redis",
            "persistence",
        ],
    );
});

void test("R8: sin worker embebido ni redis los pasos opcionales son no-ops y el resto se cierra", async () => {
    const { order, closable } = recorder();
    const steps = serverShutdownSteps({
        closeHttp: () => Promise.resolve(),
        queue: closable("queue"),
        persistence: closable("persistence"),
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order, ["queue", "persistence"]);
});

void test("R8: sin compute el orden de los demas pasos no cambia", async () => {
    const { order, stoppable, closable } = recorder();
    const steps = serverShutdownSteps({
        closeHttp: () => {
            order.push("http");
            return Promise.resolve();
        },
        worker: stoppable("worker"),
        queue: closable("queue"),
        redis: closable("redis"),
        persistence: closable("persistence"),
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order, ["http", "worker", "queue", "redis", "persistence"]);
});

void test("R8: el worker autonomo cierra reconciliador, worker, cola y persistencia en ese orden", async () => {
    const { order, stoppable, closable } = recorder();
    const steps = workerShutdownSteps({
        background: stoppable("reconciler"),
        worker: stoppable("worker"),
        queue: closable("queue"),
        persistence: closable("persistence"),
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order, ["reconciler", "worker", "queue", "persistence"]);
});

void test("R8: el worker sin persistencia ni reconciliador solo cierra worker y cola", async () => {
    const { order, stoppable, closable } = recorder();
    const steps = workerShutdownSteps({ worker: stoppable("worker"), queue: closable("queue") });
    assert.deepEqual(
        steps.map((step) => step.name),
        ["worker", "queue"],
    );
    for (const step of steps) await step.run();
    assert.deepEqual(order, ["worker", "queue"]);
});

void test("R14: el paso realtime corre antes de http server y es no-op cuando no hay canal", async () => {
    const { order, closable } = recorder();
    const steps = serverShutdownSteps({
        closeHttp: () => {
            order.push("http");
            return Promise.resolve();
        },
        realtime: closable("realtime"),
        queue: closable("queue"),
        persistence: closable("persistence"),
    });
    for (const step of steps) await step.run();
    assert.deepEqual(order.slice(0, 2), ["realtime", "http"]);

    const without = serverShutdownSteps({
        closeHttp: () => Promise.resolve(),
        queue: closable("q"),
        persistence: closable("p"),
    });
    await assert.doesNotReject(without[0].run());
});
