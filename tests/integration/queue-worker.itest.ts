import { before, test } from "node:test";
import assert from "node:assert/strict";
import { ack } from "../../src/application/job-queue.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { createQueueRuntime } from "../../src/infrastructure/queue/create-queue-runtime.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { spawnTs } from "../support/process-helpers.js";
import {
    enabledRedis,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    sleep,
    startProxy,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";

let skip: string | false = false;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[queue-worker.itest] ${skip}`);
    }
});

function workerTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

function workerEnv(config: ReturnType<typeof testQueueConfig>, url = REDIS_URL): Record<string, string> {
    return {
        REDIS_URL: url,
        QUEUE_PREFIX: config.prefix,
        QUEUE_NAME: config.name,
        QUEUE_SHUTDOWN_TIMEOUT_MS: "2000",
        QUEUE_BACKOFF_BASE_MS: "50",
        QUEUE_BACKOFF_MAX_MS: "200",
    };
}

function producerFor(config: ReturnType<typeof testQueueConfig>): BullMqJobQueue {
    return new BullMqJobQueue(config, enabledRedis(), new ConnectionWatcher(() => undefined));
}

workerTest("R8 R11: un proceso worker real consume un trabajo encolado y termina limpio con SIGTERM", async () => {
    const config = testQueueConfig(randomPrefix());
    const queue = producerFor(config);
    const worker = spawnTs("tests/support/test-worker.ts", [], workerEnv(config));
    try {
        await worker.waitForOutput(/"event":"worker_started"/);
        const { id } = await queue.enqueue("echo", { greeting: "hola" });
        await worker.waitForOutput(new RegExp(`handled ${id} \\{"greeting":"hola"\\}`));
        await until(async () => (await queue.stats()).workers >= 1);
        worker.child.kill("SIGTERM");
        const result = await worker.exited;
        assert.equal(result.code, 0, result.stderr);
        assert.ok(result.stdout.includes('"event":"server_stopping"'));
        await until(async () => (await queue.stats()).workers === 0);
        const stats = await queue.stats();
        assert.equal(stats.waiting + stats.active + stats.deadLettered, 0);
    } finally {
        worker.child.kill("SIGKILL");
        await queue.close();
        await obliterate(config);
    }
});

workerTest("R8 R9: dos procesos worker reparten los trabajos sin ejecutarlos dos veces", async () => {
    const config = testQueueConfig(randomPrefix());
    const queue = producerFor(config);
    const workers = [0, 1].map(() => spawnTs("tests/support/test-worker.ts", [], workerEnv(config)));
    try {
        for (const worker of workers) await worker.waitForOutput(/"event":"worker_started"/);
        const ids: string[] = [];
        for (let index = 0; index < 20; index++) ids.push((await queue.enqueue("echo", { index })).id);
        await until(() => {
            const handled = workers.flatMap((worker) => [...worker.output().matchAll(/handled (\S+) /g)]);
            return handled.length >= 20;
        });
        await sleep(200);
        const handled = workers.flatMap((worker) => [...worker.output().matchAll(/handled (\S+) /g)].map((m) => m[1]));
        assert.equal(handled.length, 20);
        assert.deepEqual([...new Set(handled)].sort(), [...ids].sort());
        for (const worker of workers) worker.child.kill("SIGTERM");
        for (const worker of workers) assert.equal((await worker.exited).code, 0);
    } finally {
        for (const worker of workers) worker.child.kill("SIGKILL");
        await queue.close();
        await obliterate(config);
    }
});

workerTest("R9: el worker arranca con Redis caido, avisa una vez y consume cuando vuelve", async () => {
    const config = testQueueConfig(randomPrefix());
    const queue = producerFor(config);
    const proxy = await startProxy(REDIS_URL);
    await proxy.pause();
    const worker = spawnTs("tests/support/test-worker.ts", [], workerEnv(config, proxy.url));
    try {
        await worker.waitForOutput(/"event":"worker_started"/);
        await until(() => worker.errorOutput().includes('"event":"queue_runtime_warning","state":"unavailable"'));
        assert.equal(worker.child.exitCode, null);
        const { id } = await queue.enqueue("echo", { n: 1 });
        await proxy.resume();
        await worker.waitForOutput(new RegExp(`handled ${id} `));
        await until(() => worker.output().includes('"event":"queue_runtime_warning","state":"recovered"'));
        const warnings = worker.errorOutput();
        assert.equal(warnings.match(/"event":"queue_runtime_warning","state":"unavailable"/g)?.length, 1);
        assert.ok(!warnings.includes(proxy.url) && !worker.output().includes(proxy.url));
        worker.child.kill("SIGTERM");
        assert.equal((await worker.exited).code, 0);
    } finally {
        worker.child.kill("SIGKILL");
        await proxy.close();
        await queue.close();
        await obliterate(config);
    }
});

workerTest("R11: tras worker.stop y runtime.close el proceso no conserva sockets abiertos", async () => {
    const tcpHandles = (): number => process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap").length;
    const baseline = tcpHandles();
    const config = testQueueConfig(randomPrefix());
    const runtime = createQueueRuntime({ config, redisConfig: enabledRedis(), log: () => undefined });
    const worker = runtime.createWorker();
    let handled = 0;
    worker.register("n", () => {
        handled += 1;
        return Promise.resolve(ack());
    });
    await worker.start();
    await runtime.queue.enqueue("n", {});
    await until(() => handled === 1);
    await worker.stop();
    await runtime.close();
    await obliterate(config);
    await until(() => tcpHandles() <= baseline, 5000);
});
