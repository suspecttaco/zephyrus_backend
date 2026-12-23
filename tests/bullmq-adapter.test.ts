import { test } from "node:test";
import assert from "node:assert/strict";
import { UnrecoverableError } from "bullmq";
import { ack, nack, type JobHandler } from "../src/application/job-queue.js";
import {
    isDefinitiveFailure,
    JobNackError,
    runHandler,
    settleResult,
    type JobLike,
} from "../src/infrastructure/queue/bullmq-job-worker.js";
import { deadLetterQueueName } from "../src/infrastructure/queue/bullmq-dead-letters.js";
import { jobOptions } from "../src/infrastructure/queue/bullmq-job-queue.js";
import { buildBullConnection, ConnectionWatcher } from "../src/infrastructure/queue/queue-connection.js";
import { loadQueueConfig } from "../src/infrastructure/queue/queue-config.js";
import { loadRedisConfig } from "../src/infrastructure/connections/redis-config.js";

const redis = loadRedisConfig({ REDIS_URL: "redis://user:SECRETSENTINEL@cache.internal:6380/2" });
if (!redis.enabled) throw new Error("fixture must enable redis");
const config = loadQueueConfig({}, redis);

function job(overrides: Partial<JobLike> = {}): JobLike {
    return {
        id: "7",
        name: "mail.send",
        data: { to: "a" },
        attemptsStarted: 1,
        opts: { attempts: 5 },
        timestamp: 1_700_000_000_000,
        ...overrides,
    };
}

void test("R4: ack se traduce en retorno normal", () => {
    assert.doesNotThrow(() => {
        settleResult(ack());
    });
});

void test("R4: nack con reintento lanza JobNackError y sin reintento UnrecoverableError, con el motivo saneado", () => {
    assert.throws(
        () => {
            settleResult(nack("try\nagain"));
        },
        (error) => error instanceof JobNackError && error.message === "try again",
    );
    assert.throws(
        () => {
            settleResult(nack("never", { retry: false }));
        },
        (error) => error instanceof UnrecoverableError && error.message === "never",
    );
});

void test("R4: el handler recibe el contexto con intento, maximo y fecha de encolado", async () => {
    let received: unknown;
    const handlers = new Map<string, JobHandler>([
        [
            "mail.send",
            (context) => {
                received = context;
                return Promise.resolve(ack());
            },
        ],
    ]);
    await runHandler(handlers, job({ attemptsStarted: 3 }), 9);
    assert.deepEqual(received, {
        id: "7",
        name: "mail.send",
        data: { to: "a" },
        attempt: 3,
        maxAttempts: 5,
        enqueuedAt: new Date(1_700_000_000_000),
    });
});

void test("R4: una excepcion del handler equivale a nack con reintento y un nombre sin handler es irrecuperable", async () => {
    const handlers = new Map<string, JobHandler>([["mail.send", () => Promise.reject(new Error("boom"))]]);
    await assert.rejects(
        runHandler(handlers, job(), 5),
        (error) => error instanceof JobNackError && error.message === "Error: boom",
    );
    await assert.rejects(
        runHandler(handlers, job({ name: "other" }), 5),
        (error) => error instanceof UnrecoverableError && error.message.includes("no handler registered"),
    );
});

void test("R6: es fallo definitivo si es irrecuperable o ya se agotaron los intentos", () => {
    assert.equal(isDefinitiveFailure(new UnrecoverableError("x"), 1, 5), true);
    assert.equal(isDefinitiveFailure(new JobNackError("x"), 5, 5), true);
    assert.equal(isDefinitiveFailure(new JobNackError("x"), 4, 5), false);
});

void test("R3: las opciones del trabajo fijan intentos, backoff personalizado y retencion acotada", () => {
    assert.deepEqual(jobOptions(config, { jobId: "a", delayMs: 10 }), {
        jobId: "a",
        delay: 10,
        attempts: 5,
        backoff: { type: "custom" },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 604_800 },
        stackTraceLimit: 0,
    });
    assert.equal(jobOptions(config, { jobId: "a", releaseOnComplete: true }).removeOnComplete, true);
    assert.equal(deadLetterQueueName("jobs"), "jobs-dlq");
});

void test("R12: las conexiones del worker y del productor usan opciones distintas y propias de BullMQ", () => {
    const producer = buildBullConnection(redis, "producer");
    const worker = buildBullConnection(redis, "worker");
    assert.deepEqual(
        [producer, worker].map((options) => [
            (options as { maxRetriesPerRequest: unknown }).maxRetriesPerRequest,
            (options as { enableOfflineQueue: unknown }).enableOfflineQueue,
        ]),
        [
            [1, false],
            [null, true],
        ],
    );
    assert.equal((worker as { url: string }).url, redis.url);
});

void test("R9: el watcher avisa una vez por transicion y nunca incluye la URL", () => {
    const messages: string[] = [];
    const watcher = new ConnectionWatcher((message) => messages.push(message));
    watcher.up();
    watcher.down(Object.assign(new Error(redis.url), { code: "ECONNREFUSED" }));
    watcher.down(new Error("again"));
    watcher.up();
    watcher.up();
    assert.equal(messages.length, 2);
    const [down, up] = messages.map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(
        [down.level, down.event, down.state, down.code, up.level, up.event, up.state],
        ["warn", "queue_runtime_warning", "unavailable", "ECONNREFUSED", "info", "queue_runtime_warning", "recovered"],
    );
    assert.ok(messages.every((message) => !message.includes("SECRETSENTINEL")));
    assert.equal(watcher.state, "up");
});
