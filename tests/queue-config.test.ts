import { test } from "node:test";
import assert from "node:assert/strict";
import { loadQueueConfig } from "../src/infrastructure/queue/queue-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import type { RedisConfig } from "../src/infrastructure/connections/redis-config.js";

const off: RedisConfig = { enabled: false };
const on: RedisConfig = {
    enabled: true,
    url: "redis://u:SECRETSENTINEL@h:6379",
    connectTimeoutMs: 1000,
    commandTimeoutMs: 300,
};

function failure(env: NodeJS.ProcessEnv, redis: RedisConfig = on): ConfigError {
    try {
        loadQueueConfig(env, redis);
    } catch (error) {
        assert.ok(error instanceof ConfigError);
        return error;
    }
    return assert.fail("expected ConfigError");
}

void test("R7: los defectos coinciden con el spec", () => {
    assert.deepEqual(loadQueueConfig({}, on), {
        driver: "redis",
        name: "jobs",
        prefix: "sgfpc",
        maxAttempts: 5,
        backoffBaseMs: 1000,
        backoffMaxMs: 60_000,
        concurrency: 5,
        lockDurationMs: 30_000,
        enqueueTimeoutMs: 500,
        maxPayloadBytes: 65_536,
        shutdownTimeoutMs: 8000,
        failedRetentionSeconds: 604_800,
        embeddedWorker: true,
    });
});

void test("R7: el driver por defecto depende de REDIS_URL y redis sin URL aborta", () => {
    assert.equal(loadQueueConfig({}, off).driver, "memory");
    assert.equal(loadQueueConfig({}, on).driver, "redis");
    assert.equal(loadQueueConfig({ QUEUE_DRIVER: "memory" }, on).driver, "memory");
    assert.equal(failure({ QUEUE_DRIVER: "redis" }, off).message, "QUEUE_DRIVER is redis but REDIS_URL is not set");
    assert.match(failure({ QUEUE_DRIVER: "kafka" }).message, /^QUEUE_DRIVER must be either redis or memory$/);
});

void test("R7: cada variable numérica rechaza fuera de rango y acepta los extremos", () => {
    const ranges: [string, number, number][] = [
        ["QUEUE_MAX_ATTEMPTS", 1, 20],
        ["QUEUE_BACKOFF_BASE_MS", 10, 600_000],
        ["QUEUE_CONCURRENCY", 1, 100],
        ["QUEUE_LOCK_DURATION_MS", 5000, 600_000],
        ["QUEUE_ENQUEUE_TIMEOUT_MS", 50, 5000],
        ["QUEUE_MAX_PAYLOAD_BYTES", 1024, 1_048_576],
        ["QUEUE_SHUTDOWN_TIMEOUT_MS", 500, 60_000],
    ];
    for (const [name, min, max] of ranges) {
        assert.doesNotThrow(() => loadQueueConfig({ [name]: String(min) }, on), name);
        assert.doesNotThrow(() => loadQueueConfig({ [name]: String(max) }, on), name);
        assert.equal(failure({ [name]: String(min - 1) }).message.split(" ")[0], name);
        assert.equal(failure({ [name]: String(max + 1) }).message.split(" ")[0], name);
        assert.equal(failure({ [name]: "abc" }).message.split(" ")[0], name);
    }
});

void test("R7: QUEUE_BACKOFF_MAX_MS no puede ser menor que la base", () => {
    const error = failure({ QUEUE_BACKOFF_BASE_MS: "5000", QUEUE_BACKOFF_MAX_MS: "4000" });
    assert.equal(error.message, "QUEUE_BACKOFF_MAX_MS must not be lower than QUEUE_BACKOFF_BASE_MS");
    assert.equal(
        loadQueueConfig({ QUEUE_BACKOFF_BASE_MS: "5000", QUEUE_BACKOFF_MAX_MS: "5000" }, on).backoffMaxMs,
        5000,
    );
});

void test("R7: QUEUE_NAME y QUEUE_PREFIX validan su alfabeto", () => {
    assert.equal(loadQueueConfig({ QUEUE_NAME: "mail-1" }, on).name, "mail-1");
    for (const name of ["Jobs", "a b", "a:b", "a_b", "x".repeat(41)]) {
        assert.equal(failure({ QUEUE_NAME: name }).message.split(" ")[0], "QUEUE_NAME");
    }
    assert.equal(failure({ QUEUE_PREFIX: "a:b" }).message.split(" ")[0], "QUEUE_PREFIX");
});

void test("R7: QUEUE_EMBEDDED_WORKER admite solo 1 y 0", () => {
    assert.equal(loadQueueConfig({ QUEUE_EMBEDDED_WORKER: "0" }, on).embeddedWorker, false);
    assert.equal(loadQueueConfig({ QUEUE_EMBEDDED_WORKER: "1" }, on).embeddedWorker, true);
    assert.equal(failure({ QUEUE_EMBEDDED_WORKER: "true" }).message.split(" ")[0], "QUEUE_EMBEDDED_WORKER");
});

void test("R7: los mensajes de error no repiten el valor recibido ni la URL de Redis", () => {
    for (const env of [
        { QUEUE_CONCURRENCY: "VALUESENTINEL" },
        { QUEUE_NAME: "VALUESENTINEL" },
        { QUEUE_DRIVER: "VALUESENTINEL" },
        { QUEUE_EMBEDDED_WORKER: "VALUESENTINEL" },
        { QUEUE_BACKOFF_BASE_MS: "VALUESENTINEL" },
    ]) {
        const { message } = failure(env);
        assert.ok(!message.includes("VALUESENTINEL") && !message.includes("SECRETSENTINEL"), message);
    }
    assert.ok(!failure({ QUEUE_DRIVER: "redis" }, off).message.includes("SECRETSENTINEL"));
});
