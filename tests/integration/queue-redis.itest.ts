import { before, test } from "node:test";
import assert from "node:assert/strict";
import { ack, nack, QueueUnavailableError } from "../../src/application/job-queue.js";
import { enqueueBestEffort } from "../../src/application/enqueue-best-effort.js";
import { BullMqDeadLetters, type DeadLetterStore } from "../../src/infrastructure/queue/bullmq-dead-letters.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { defineJobQueueContract } from "../contracts/job-queue-contract.js";
import {
    createRedisHarness,
    enabledRedis,
    newWorker,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    sleep,
    startProxy,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";

const prefix = randomPrefix();
let skip: string | false = false;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[queue-redis.itest] ${skip}`);
    }
});

defineJobQueueContract("redis", createRedisHarness(prefix), { skip: () => skip });

const silent = (): void => undefined;

function redisTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

async function withQueue(
    overrides: Parameters<typeof testQueueConfig>[1],
    body: (context: {
        config: ReturnType<typeof testQueueConfig>;
        queue: BullMqJobQueue;
        watcher: ConnectionWatcher;
    }) => Promise<void>,
): Promise<void> {
    const config = testQueueConfig(prefix, overrides);
    const watcher = new ConnectionWatcher(silent);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    try {
        await body({ config, queue, watcher });
    } finally {
        await queue.close();
        await obliterate(config);
    }
}

redisTest("R4: dos workers sobre la misma cola se reparten 50 trabajos sin ejecuciones duplicadas", async () => {
    await withQueue({ concurrency: 5 }, async ({ config, queue, watcher }) => {
        const runs = new Map<string, number>();
        const workers = [newWorker(config, watcher), newWorker(config, watcher)];
        const perWorker = [0, 0];
        for (const [index, worker] of workers.entries()) {
            worker.register("n", async (job) => {
                runs.set(job.id, (runs.get(job.id) ?? 0) + 1);
                perWorker[index] = (perWorker[index] ?? 0) + 1;
                await sleep(15);
                return ack();
            });
            await worker.start();
        }
        for (let index = 0; index < 50; index++) await queue.enqueue("n", {}, { jobId: `j${String(index)}` });
        await until(() => runs.size === 50 && perWorker[0] + perWorker[1] >= 50);
        await sleep(200);
        assert.equal(runs.size, 50);
        assert.ok([...runs.values()].every((count) => count === 1));
        assert.ok(
            perWorker.every((count) => count > 0),
            `reparto ${perWorker.join("/")}`,
        );
        assert.equal((await queue.stats()).workers >= 1, true);
        for (const worker of workers) await worker.stop();
    });
});

redisTest("R4: un trabajo cuyo worker se fuerza a cerrar sin confirmar se reasigna a otro", async () => {
    await withQueue({ lockDurationMs: 1000 }, async ({ config, queue, watcher }) => {
        const attempts: number[] = [];
        const stuck = newWorker({ ...config, shutdownTimeoutMs: 300 }, watcher, { stalledIntervalMs: 500 });
        stuck.register("n", () => new Promise<never>(() => undefined));
        await stuck.start();
        await queue.enqueue("n", {}, { jobId: "stalled-1" });
        await until(async () => (await queue.stats()).active === 1);
        const rescuer = newWorker(config, watcher, { stalledIntervalMs: 500 });
        rescuer.register("n", (job) => {
            attempts.push(job.attempt);
            return Promise.resolve(ack());
        });
        await rescuer.start();
        const started = Date.now();
        await stuck.stop();
        assert.ok(Date.now() - started < 2500, "stop respeta el plazo");
        await until(() => attempts.length === 1, 15_000);
        assert.deepEqual(attempts, [2]);
        await rescuer.stop();
    });
});

redisTest("R11: stop con trabajo activo vence el plazo, fuerza el cierre y no pierde el trabajo", async () => {
    await withQueue({}, async ({ config, queue, watcher }) => {
        const worker = newWorker({ ...config, shutdownTimeoutMs: 400, lockDurationMs: 1000 }, watcher);
        worker.register("n", () => new Promise<never>(() => undefined));
        await worker.start();
        await queue.enqueue("n", {}, { jobId: "slow-1" });
        await until(async () => (await queue.stats()).active === 1);
        const started = Date.now();
        await worker.stop();
        const elapsed = Date.now() - started;
        assert.ok(elapsed >= 350 && elapsed < 2500, `elapsed ${String(elapsed)}`);
        const stats = await queue.stats();
        assert.equal(stats.deadLettered, 0);
        assert.equal(stats.waiting + stats.active, 1);
    });
});

redisTest("R9: enqueue y stats contra un Redis inaccesible fallan rapido con QueueUnavailableError", async () => {
    const config = testQueueConfig(prefix, { enqueueTimeoutMs: 300 });
    const queue = new BullMqJobQueue(config, enabledRedis("redis://127.0.0.1:1"), new ConnectionWatcher(silent));
    try {
        await sleep(100);
        for (const call of [() => queue.enqueue("n", { secret: "SECRETSENTINEL" }), () => queue.stats()]) {
            const started = Date.now();
            await assert.rejects(call, QueueUnavailableError);
            assert.ok(Date.now() - started < 300 + 400, `elapsed ${String(Date.now() - started)}`);
        }
        const logged: unknown[] = [];
        const started = Date.now();
        await enqueueBestEffort(queue, "n", { secret: "SECRETSENTINEL" }, (_, error) => logged.push(error), 300);
        assert.ok(Date.now() - started < 700);
        assert.ok(!JSON.stringify(logged).includes("SECRETSENTINEL"));
    } finally {
        await queue.close();
    }
});

redisTest("R9: la cola avisa una vez cuando Redis cae y una vez cuando vuelve, y enqueue recupera", async () => {
    const proxy = await startProxy(REDIS_URL);
    const messages: string[] = [];
    const config = testQueueConfig(prefix, { enqueueTimeoutMs: 400 });
    const watcher = new ConnectionWatcher((message) => messages.push(message));
    const queue = new BullMqJobQueue(config, enabledRedis(proxy.url), watcher);
    try {
        await until(
            async () =>
                await queue.enqueue("n", {}).then(
                    () => true,
                    () => false,
                ),
        );
        await proxy.pause();
        await until(() =>
            messages.some((message) => message.includes('"event":"queue_runtime_warning","state":"unavailable"')),
        );
        await assert.rejects(queue.enqueue("n", {}), QueueUnavailableError);
        await sleep(600);
        await proxy.resume();
        await until(
            async () =>
                await queue.enqueue("n", {}).then(
                    () => true,
                    () => false,
                ),
            15_000,
        );
        assert.equal(
            messages.filter((message) => message.includes('"event":"queue_runtime_warning","state":"unavailable"'))
                .length,
            1,
        );
        assert.equal(
            messages.filter((message) => message.includes('"event":"queue_runtime_warning","state":"recovered"'))
                .length,
            1,
        );
        assert.ok(messages.every((message) => !message.includes(proxy.url)));
    } finally {
        await queue.close();
        await proxy.close();
        await obliterate(config);
    }
});

redisTest("R6: la DLQ es idempotente ante dos volcados del mismo id", async () => {
    const config = testQueueConfig(prefix);
    const store = new BullMqDeadLetters(config, enabledRedis(), new ConnectionWatcher(silent));
    try {
        const record = {
            id: "same",
            name: "n",
            data: { a: 1 },
            reason: "x",
            attempts: 3,
            enqueuedAt: new Date(1000),
            failedAt: new Date(2000),
        };
        await store.add(record);
        await store.add({ ...record, reason: "second" });
        assert.equal(await store.count(), 1);
        assert.equal((await store.get("same"))?.reason, "x");
    } finally {
        await store.close();
        await obliterate(config);
    }
});

redisTest(
    "R6: un volcado a la DLQ fallido deja el trabajo en failed y el barrido de un worker nuevo lo completa",
    async () => {
        await withQueue({}, async ({ config, queue, watcher }) => {
            const logs: string[] = [];
            const real = new BullMqDeadLetters(config, enabledRedis(), watcher);
            const failing: DeadLetterStore = {
                add: () => Promise.reject(new Error("dlq write failed")),
                has: (id) => real.has(id),
                get: (id) => real.get(id),
                list: (page) => real.list(page),
                remove: (id) => real.remove(id),
                count: () => real.count(),
                close: () => real.close(),
            };
            const first = newWorker(config, watcher, { deadLetters: failing, log: (message) => logs.push(message) });
            first.register("bad", () => Promise.resolve(nack("no", { retry: false })));
            await first.start();
            await queue.enqueue("bad", { v: 1 }, { jobId: "lost-1" });
            await until(async () => (await queue.stats()).failed === 1);
            await until(() => logs.some((line) => line.includes('"what":"dead_letter_write_failed","jobId":"lost-1"')));
            assert.equal((await queue.stats()).deadLettered, 0);
            await first.stop();

            const second = newWorker(config, watcher);
            second.register("bad", () => Promise.resolve(ack()));
            await second.start();
            await until(async () => (await queue.stats()).deadLettered === 1);
            const [letter] = await queue.deadLetters();
            assert.equal(letter.id, "lost-1");
            assert.equal(letter.reason, "no");
            await second.stop();
        });
    },
);

redisTest("R10: los registros de fallo incluyen id, nombre e intento y nunca los datos", async () => {
    await withQueue({}, async ({ config, queue, watcher }) => {
        const logs: string[] = [];
        const worker = newWorker(config, watcher, { log: (message) => logs.push(message) });
        worker.register("n", () => Promise.reject(new Error("boom")));
        await worker.start();
        await queue.enqueue("n", { secret: "SECRETSENTINEL" }, { jobId: "log-1" });
        await until(async () => (await queue.stats()).deadLettered === 1);
        assert.ok(
            logs.some((line) => line.includes('"what":"job_failed","jobId":"log-1","name":"n","attempt":1')),
            logs.join("\n"),
        );
        assert.ok(logs.every((line) => !line.includes("SECRETSENTINEL")));
        await worker.stop();
    });
});

redisTest("R12: dos prefijos distintos no comparten trabajos ni se afectan al limpiar", async () => {
    const mine = testQueueConfig(prefix, { name: "shared" });
    const other = testQueueConfig(`${prefix}-other`, { name: "shared" });
    const watcher = new ConnectionWatcher(silent);
    const queueA = new BullMqJobQueue(mine, enabledRedis(), watcher);
    const queueB = new BullMqJobQueue(other, enabledRedis(), watcher);
    try {
        await queueA.enqueue("n", {}, { jobId: "a" });
        assert.equal((await queueA.stats()).waiting, 1);
        assert.equal((await queueB.stats()).waiting, 0);
        await queueB.enqueue("n", {}, { jobId: "b" });
        await queueB.close();
        await obliterate(other);
        assert.equal((await queueA.stats()).waiting, 1);
    } finally {
        await queueA.close();
        await queueB.close();
        await obliterate(mine);
    }
});
