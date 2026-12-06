import { before, test } from "node:test";
import assert from "node:assert/strict";
import { ack, nack } from "../../src/application/job-queue.js";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { spawnTs } from "../support/process-helpers.js";
import {
    enabledRedis,
    newWorker,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";

const CLI = "src/infrastructure/queue/cli/queue.ts";
const HEALTHCHECK = "src/queue-healthcheck.ts";
let skip: string | false = false;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[queue-cli.itest] ${skip}`);
    }
});

function cliTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

function envFor(config: ReturnType<typeof testQueueConfig>): Record<string, string> {
    return { REDIS_URL, QUEUE_PREFIX: config.prefix, QUEUE_NAME: config.name };
}

async function run(script: string, args: string[], config: ReturnType<typeof testQueueConfig>) {
    return spawnTs(script, args, envFor(config)).exited;
}

cliTest("R13: list, stats, retry y discard operan sobre la DLQ con codigos de salida 0, 1 y 2", async () => {
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const queue = new BullMqJobQueue(config, enabledRedis(), watcher);
    const worker = newWorker(config, watcher);
    try {
        worker.register("bad", () => Promise.resolve(nack("rejected", { retry: false })));
        await worker.start();
        await queue.enqueue("bad", { secret: "SECRETSENTINEL" }, { jobId: "a" });
        await queue.enqueue("bad", { secret: "SECRETSENTINEL" }, { jobId: "b" });
        await until(async () => (await queue.stats()).deadLettered === 2);
        await worker.stop();

        const list = await run(CLI, ["list"], config);
        assert.equal(list.code, 0, list.stderr);
        const letters = JSON.parse(list.stdout) as Record<string, unknown>[];
        assert.deepEqual(
            letters.map((letter) => [letter.id, letter.name, letter.reason, letter.attempts]),
            [
                ["a", "bad", "rejected", 1],
                ["b", "bad", "rejected", 1],
            ],
        );
        assert.ok(letters.every((letter) => !("data" in letter)));
        assert.ok(!list.stdout.includes("SECRETSENTINEL"));

        const withData = JSON.parse((await run(CLI, ["list", "--with-data"], config)).stdout) as { data: unknown }[];
        assert.deepEqual(withData[0]?.data, { secret: "SECRETSENTINEL" });

        const stats = JSON.parse((await run(CLI, ["stats"], config)).stdout) as Record<string, number>;
        assert.equal(stats.deadLettered, 2);

        const retry = await run(CLI, ["retry", "a"], config);
        assert.equal(retry.code, 0, retry.stderr);
        assert.deepEqual(JSON.parse(retry.stdout), { id: "a", retried: true });
        assert.deepEqual([(await queue.stats()).waiting, (await queue.stats()).deadLettered], [1, 1]);

        const discard = await run(CLI, ["discard", "b"], config);
        assert.equal(discard.code, 0, discard.stderr);
        assert.deepEqual(JSON.parse(discard.stdout), { id: "b", discarded: true });
        assert.equal((await queue.stats()).deadLettered, 0);

        assert.equal((await run(CLI, ["discard", "b"], config)).code, 2);
        assert.equal((await run(CLI, ["retry", "missing"], config)).code, 2);
    } finally {
        await worker.stop();
        await queue.close();
        await obliterate(config);
    }
});

cliTest("R13: un uso incorrecto o un driver memory salen con 1 y un mensaje claro", async () => {
    const config = testQueueConfig(randomPrefix());
    for (const args of [
        [],
        ["bogus"],
        ["retry"],
        ["discard"],
        ["list", "extra"],
        ["stats", "--bogus"],
        ["retry", "a", "--with-data"],
    ]) {
        const result = await run(CLI, args, config);
        assert.equal(result.code, 1, args.join(" "));
        assert.ok(result.stderr.includes("usage"), result.stderr);
    }
    const memory = await spawnTs(CLI, ["stats"], { QUEUE_DRIVER: "memory" }).exited;
    assert.equal(memory.code, 1);
    assert.ok(memory.stderr.includes("memory"));
    const unreachable = await spawnTs(CLI, ["stats"], { REDIS_URL: "redis://127.0.0.1:1" }).exited;
    assert.equal(unreachable.code, 1);
    assert.ok(!unreachable.stderr.includes("127.0.0.1:1"));
});

cliTest("R15: el healthcheck sale con 0 solo si Redis responde y hay un worker conectado", async () => {
    const config = testQueueConfig(randomPrefix());
    const watcher = new ConnectionWatcher(() => undefined);
    const worker = newWorker(config, watcher);
    try {
        assert.equal((await run(HEALTHCHECK, [], config)).code, 1);
        worker.register("n", () => Promise.resolve(ack()));
        await worker.start();
        await until(async () => (await run(HEALTHCHECK, [], config)).code === 0);
        await worker.stop();
        await until(async () => (await run(HEALTHCHECK, [], config)).code === 1);
        const down = await spawnTs(HEALTHCHECK, [], { REDIS_URL: "redis://127.0.0.1:1" }).exited;
        assert.equal(down.code, 1);
        const memory = await spawnTs(HEALTHCHECK, [], {}).exited;
        assert.equal(memory.code, 1);
    } finally {
        await worker.stop();
        await obliterate(config);
    }
});
