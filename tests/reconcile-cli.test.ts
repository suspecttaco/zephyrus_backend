import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueueUnavailableError, type EnqueueReceipt, type JobQueue } from "../src/application/job-queue.js";
import { SettlementTransition } from "../src/domain/entities/settlement-transition.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { runReconcileCli } from "../src/infrastructure/notifications/cli/reconcile-cli.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { InMemoryJobQueue } from "../src/infrastructure/queue/memory-job-queue.js";
import type { Persistence } from "../src/infrastructure/persistence.js";

const ENV = {
    REDIS_URL: "redis://127.0.0.1:1",
    QUEUE_DRIVER: "redis",
    PERSISTENCE_DRIVER: "postgres",
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/x",
};

async function setup(enqueue: (inner: InMemoryJobQueue) => Promise<EnqueueReceipt>) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const now = new Date("2026-11-15T12:00:00.000Z");
    for (const age of [100, 200]) {
        await repos.settlementHistoryRepository.append(
            SettlementTransition.restore({
                id: randomUUID(),
                settlementId: randomUUID(),
                fromStatus: null,
                toStatus: SettlementStatus.CALCULATED_PENDING,
                actorUserId: randomUUID(),
                notes: null,
                createdAt: new Date(now.getTime() - age * 1000),
            }),
        );
    }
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
        now: () => now,
        createPersistence: () =>
            Promise.resolve({
                ...repos,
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

void test("R9: el comando imprime los contadores en JSON, cierra cola y persistencia y sale con 0", async () => {
    const { deps, io, out, err, closed } = await setup((queue) =>
        queue.enqueue("n", {}).then(() => ({ id: "x", duplicate: false })),
    );
    assert.equal(await runReconcileCli(ENV, io, deps), 0);
    assert.deepEqual(JSON.parse(out[0]), { found: 2, enqueued: 2, duplicates: 0, failed: 0 });
    assert.deepEqual(err, []);
    assert.deepEqual(closed.sort(), ["persistence", "queue"]);
});

void test("R9: sale con 0 aunque haya failed y los muestra", async () => {
    let calls = 0;
    const { deps, io, out } = await setup(() => {
        calls += 1;
        return calls === 1
            ? Promise.resolve({ id: "x", duplicate: true })
            : Promise.reject(new QueueUnavailableError());
    });
    // El preflight (stats) usa la cola real en memoria y pasa; solo los encolados fallan.
    assert.equal(await runReconcileCli(ENV, io, deps), 0);
    assert.deepEqual(JSON.parse(out[0]), { found: 2, enqueued: 0, duplicates: 1, failed: 1 });
});

void test("R9: sale con 1 si el preflight de la cola falla y no imprime contadores", async () => {
    const { deps, io, out, err, closed } = await setup(() => Promise.resolve({ id: "x", duplicate: false }));
    const failing = {
        ...deps,
        createQueueRuntime: () => {
            const queue = {
                stats: () => Promise.reject(new QueueUnavailableError()),
                close: () => Promise.resolve(),
            } as unknown as JobQueue;
            return { queue, createWorker: () => ({}) as never, close: () => Promise.resolve() };
        },
    };
    assert.equal(await runReconcileCli(ENV, io, failing), 1);
    assert.deepEqual(out, []);
    assert.match(err[0], /notifications:reconcile: QueueUnavailableError/);
    assert.deepEqual(closed, ["persistence"]);
});

void test("R9: sale con 1 con configuracion invalida, cola o persistencia en memoria, sin abrir nada", async () => {
    const { deps, io, out, err } = await setup(() => Promise.resolve({ id: "x", duplicate: false }));
    const never = {
        ...deps,
        createPersistence: () => Promise.reject(new Error("no debe abrirse")),
        createQueueRuntime: () => {
            throw new Error("no debe crearse");
        },
    };
    const SENTINEL = "VALUESENTINEL";
    assert.equal(await runReconcileCli({ ...ENV, NOTIFICATIONS_RECONCILE_BATCH: SENTINEL }, io, never), 1);
    assert.equal(await runReconcileCli({ ...ENV, PERSISTENCE_DRIVER: "memory" }, io, never), 1);
    assert.equal(await runReconcileCli({ ...ENV, QUEUE_DRIVER: "memory" }, io, never), 1);
    assert.equal(
        await runReconcileCli({ PERSISTENCE_DRIVER: "postgres", DATABASE_URL: ENV.DATABASE_URL }, io, never),
        1,
    );
    assert.deepEqual(out, []);
    assert.match(err[0], /NOTIFICATIONS_RECONCILE_BATCH/);
    assert.match(err[1], /PERSISTENCE_DRIVER resolves to memory/);
    assert.match(err[2], /QUEUE_DRIVER resolves to memory/);
    assert.match(err[3], /QUEUE_DRIVER resolves to memory/);
    assert.ok(!err.join("\n").includes(SENTINEL));
});

void test("R9: sale con 1 si la base no abre y no filtra la contrasena", async () => {
    const { deps, io, err } = await setup(() => Promise.resolve({ id: "x", duplicate: false }));
    const code = await runReconcileCli({ ...ENV, DATABASE_URL: "postgres://u:SECRETPASS@127.0.0.1:1/x" }, io, {
        ...deps,
        createPersistence: () =>
            Promise.reject(new Error("connect ECONNREFUSED postgres://u:SECRETPASS@127.0.0.1:1/x")),
    });
    assert.equal(code, 1);
    assert.ok(!err.join("\n").includes("SECRETPASS"));
});
