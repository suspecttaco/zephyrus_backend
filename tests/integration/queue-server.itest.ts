import { before, test } from "node:test";
import assert from "node:assert/strict";
import { BullMqJobQueue } from "../../src/infrastructure/queue/bullmq-job-queue.js";
import { ConnectionWatcher } from "../../src/infrastructure/queue/queue-connection.js";
import { spawnTs } from "../support/process-helpers.js";
import {
    enabledRedis,
    obliterate,
    randomPrefix,
    reachable,
    REDIS_URL,
    testQueueConfig,
    until,
} from "../support/redis-queue-support.js";

const JWT_SECRET = "queue-server-jwt-secret-0123456789-abcdef";
const LISTENING = /"event":"server_started".*"port":(\d+)/;
let skip: string | false = false;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[queue-server.itest] ${skip}`);
    }
});

function serverTest(name: string, body: () => Promise<void>): void {
    void test(name, async (t) => {
        if (skip) {
            t.skip(skip);
            return;
        }
        await body();
    });
}

interface HealthBody {
    services: { queue: string; redis: string };
    queue: null | { driver: string; waiting: number; deadLettered: number; workers: number };
}

async function getHealth(port: string): Promise<{ status: number; body: HealthBody }> {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    return { status: response.status, body: (await response.json()) as HealthBody };
}

function startServer(config: ReturnType<typeof testQueueConfig>, env: Record<string, string> = {}) {
    return spawnTs("src/server.ts", [], {
        JWT_SECRET,
        PORT: "0",
        REDIS_URL: REDIS_URL,
        QUEUE_PREFIX: config.prefix,
        QUEUE_NAME: config.name,
        QUEUE_SHUTDOWN_TIMEOUT_MS: "2000",
        ...env,
    });
}

serverTest("R10 R8 R11: con Redis real el health informa up con contadores y el worker embebido procesa", async () => {
    const config = testQueueConfig(randomPrefix());
    const queue = new BullMqJobQueue(config, enabledRedis(), new ConnectionWatcher(() => undefined));
    const server = startServer(config);
    try {
        const port = (await server.waitForOutput(LISTENING))[1];
        await until(async () => (await getHealth(port)).body.queue?.workers === 1);
        const first = await getHealth(port);
        assert.equal(first.status, 200);
        assert.equal(first.body.services.queue, "up");
        assert.equal(first.body.queue?.driver, "redis");

        await queue.enqueue("unhandled.kind", { v: 1 });
        await until(async () => (await getHealth(port)).body.queue?.deadLettered === 1);
        assert.equal((await queue.deadLetters())[0]?.name, "unhandled.kind");

        server.child.kill("SIGTERM");
        const result = await server.exited;
        assert.equal(result.code, 0, result.stderr);
        assert.ok(result.stdout.includes('"event":"server_stopping"'));
        await until(async () => (await queue.stats()).workers === 0);
    } finally {
        server.child.kill("SIGKILL");
        await queue.close();
        await obliterate(config);
    }
});

serverTest("R8: QUEUE_EMBEDDED_WORKER=0 deja la cola sin workers y el trabajo espera", async () => {
    const config = testQueueConfig(randomPrefix());
    const queue = new BullMqJobQueue(config, enabledRedis(), new ConnectionWatcher(() => undefined));
    const server = startServer(config, { QUEUE_EMBEDDED_WORKER: "0" });
    try {
        const port = (await server.waitForOutput(LISTENING))[1];
        await until(async () => (await getHealth(port)).body.services.queue === "up");
        await queue.enqueue("n", {});
        await until(async () => (await getHealth(port)).body.queue?.waiting === 1);
        assert.equal((await getHealth(port)).body.queue?.workers, 0);
        server.child.kill("SIGTERM");
        assert.equal((await server.exited).code, 0);
    } finally {
        server.child.kill("SIGKILL");
        await queue.close();
        await obliterate(config);
    }
});

serverTest(
    "R9 R10: con Redis inaccesible el servidor arranca, health da 200 con la cola down y cierra con 0",
    async () => {
        const config = testQueueConfig(randomPrefix());
        const server = startServer(config, { REDIS_URL: "redis://127.0.0.1:1" });
        try {
            const port = (await server.waitForOutput(LISTENING))[1];
            const { status, body } = await getHealth(port);
            assert.equal(status, 200);
            assert.equal(body.services.queue, "down");
            assert.equal(body.queue, null);
            assert.ok(!JSON.stringify(body).includes("127.0.0.1"));
            server.child.kill("SIGTERM");
            const result = await server.exited;
            assert.equal(result.code, 0, result.stderr);
            assert.ok(!result.stdout.includes("127.0.0.1:1") && !result.stderr.includes("127.0.0.1:1"));
        } finally {
            server.child.kill("SIGKILL");
        }
    },
);
