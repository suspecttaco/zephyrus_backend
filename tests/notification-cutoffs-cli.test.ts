import { test } from "node:test";
import assert from "node:assert/strict";
import { QueueUnavailableError, type EnqueueReceipt, type JobQueue } from "../src/application/job-queue.js";
import { runCutoffsCli } from "../src/infrastructure/notifications/cli/cutoffs-cli.js";
import { InMemoryJobQueue } from "../src/infrastructure/queue/memory-job-queue.js";
import type { Persistence } from "../src/infrastructure/persistence.js";
import { cutoffWorld } from "./support/card-cutoff-support.js";

const ENV = {
    REDIS_URL: "redis://127.0.0.1:1",
    QUEUE_DRIVER: "redis",
    PERSISTENCE_DRIVER: "postgres",
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/x",
};

async function setup(enqueue: (inner: InMemoryJobQueue) => Promise<EnqueueReceipt>) {
    const world = await cutoffWorld();
    await world.card(16, { spent: 5_000 });
    await world.card(17, { spent: 5_000 });
    await world.card(25, { spent: 5_000 });
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 3, baseMs: 10, maxMs: 100 }, maxPayloadBytes: 65_536 });
    const closed: string[] = [];
    const scripted: JobQueue = Object.assign(Object.create(queue) as JobQueue, {
        enqueue: () => enqueue(queue),
        close: () => {
            closed.push("queue");
            return Promise.resolve();
        },
    });
    const deps = {
        now: () => new Date("2026-12-15T18:00:00Z"),
        createPersistence: () =>
            Promise.resolve({
                ...world.repos,
                ping: () => Promise.resolve(),
                poolStats: () => null,
                close: () => {
                    closed.push("persistence");
                    return Promise.resolve();
                },
            } as Persistence),
        createQueueRuntime: () => ({
            queue: scripted,
            createWorker: () => ({}) as never,
            close: () => scripted.close(),
        }),
    };
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    return { deps, io, out, err, closed };
}

void test("R14: imprime los contadores del barrido en JSON, cierra todo y sale con 0", async () => {
    const { deps, io, out, err, closed } = await setup((queue) =>
        queue.enqueue("n", {}).then(() => ({ id: "x", duplicate: false })),
    );
    assert.equal(await runCutoffsCli(ENV, io, deps), 0);
    assert.deepEqual(JSON.parse(out[0]), { found: 2, enqueued: 2, duplicates: 0, failed: 0 });
    assert.deepEqual(err, []);
    assert.deepEqual(closed.sort(), ["persistence", "queue"]);
});

void test("R14: sale con 0 aunque haya failed y los muestra", async () => {
    let calls = 0;
    const { deps, io, out } = await setup(() => {
        calls += 1;
        return calls === 1
            ? Promise.resolve({ id: "x", duplicate: true })
            : Promise.reject(new QueueUnavailableError());
    });
    assert.equal(await runCutoffsCli(ENV, io, deps), 0);
    assert.deepEqual(JSON.parse(out[0]), { found: 2, enqueued: 0, duplicates: 1, failed: 1 });
});

void test("R14: sale con 1 con configuracion invalida, cola o persistencia en memoria, sin abrir nada", async () => {
    const { deps, io, out, err } = await setup(() => Promise.resolve({ id: "x", duplicate: false }));
    const never = {
        ...deps,
        createPersistence: () => Promise.reject(new Error("no debe abrirse")),
        createQueueRuntime: () => {
            throw new Error("no debe crearse");
        },
    };
    const SENTINEL = "VALUESENTINEL";
    assert.equal(await runCutoffsCli({ ...ENV, NOTIFICATIONS_CUTOFF_SCAN_BATCH: SENTINEL }, io, never), 1);
    assert.equal(await runCutoffsCli({ ...ENV, PERSISTENCE_DRIVER: "memory" }, io, never), 1);
    assert.equal(await runCutoffsCli({ ...ENV, QUEUE_DRIVER: "memory" }, io, never), 1);
    assert.deepEqual(out, []);
    assert.match(err[0], /^notifications:cutoffs: NOTIFICATIONS_CUTOFF_SCAN_BATCH/);
    assert.match(err[1], /^notifications:cutoffs: PERSISTENCE_DRIVER resolves to memory/);
    assert.match(err[2], /^notifications:cutoffs: QUEUE_DRIVER resolves to memory/);
    assert.ok(!err.join("\n").includes(SENTINEL));
});

void test("R14: sale con 1 si la base no abre y no filtra la contrasena", async () => {
    const { deps, io, err } = await setup(() => Promise.resolve({ id: "x", duplicate: false }));
    const code = await runCutoffsCli({ ...ENV, DATABASE_URL: "postgres://u:SECRETPASS@127.0.0.1:1/x" }, io, {
        ...deps,
        createPersistence: () =>
            Promise.reject(new Error("connect ECONNREFUSED postgres://u:SECRETPASS@127.0.0.1:1/x")),
    });
    assert.equal(code, 1);
    assert.ok(!err.join("\n").includes("SECRETPASS"));
});
