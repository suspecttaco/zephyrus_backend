import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { FallbackLoginAttemptStore } from "../src/infrastructure/security/fallback-login-attempt-store.js";
import { RedisLoginAttemptStore } from "../src/infrastructure/security/redis-login-attempt-store.js";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { fakeRedis, manualClock } from "./support/login-throttle-support.js";

void test("memoria: incrementa, expira con el reloj y remove borra", async () => {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now);
    assert.deepEqual(await store.read("k"), { count: 0, ttlMs: 0 });
    assert.deepEqual(await store.increment("k", 1000), { count: 1, ttlMs: 1000 });
    clock.advance(400);
    assert.deepEqual(await store.increment("k", 1000), { count: 2, ttlMs: 600 });
    clock.advance(600);
    assert.deepEqual(await store.read("k"), { count: 0, ttlMs: 0 });
    await store.increment("k", 1000);
    await store.remove("k");
    assert.deepEqual(await store.read("k"), { count: 0, ttlMs: 0 });
});

void test("memoria: al insertar 10 001 claves el tamaño no excede 10 000", async () => {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now);
    for (let i = 0; i < 10_001; i += 1) await store.increment(`k${String(i)}`, 60_000);
    assert.equal(store.size, 10_000);
    assert.equal((await store.read("k0")).count, 0);
    assert.equal((await store.read("k10000")).count, 1);
});

void test("memoria: al llenarse se purgan primero las claves expiradas", async () => {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now, 3);
    await store.increment("old1", 1000);
    await store.increment("old2", 1000);
    clock.advance(1500);
    await store.increment("young", 60_000);
    await store.increment("new", 60_000);
    assert.equal(store.size, 2);
    assert.equal((await store.read("young")).count, 1);
});

void test("redis: prefijo auth:login:, sin correo ni IP en las claves y TTL en toda clave", async () => {
    const clock = manualClock();
    const redis = fakeRedis(clock);
    const throttle = new LoginThrottle(new RedisLoginAttemptStore(redis), {
        maxAttempts: 3,
        maxAttemptsPerIp: 5,
        windowSeconds: 60,
    });
    await throttle.recordFailure("ana@example.test", "203.0.113.7");
    assert.equal(redis.keys.size, 2);
    for (const [key, entry] of redis.keys) {
        assert.match(key, /^auth:login:[ui]:[0-9a-f]{24}$/);
        assert.ok(!key.includes("ana") && !key.includes("203.0.113.7"));
        assert.equal(entry.expiresAt, clock.now() + 60_000);
    }
});

void test("redis: dos fallos concurrentes suman 2 y el TTL se fija una sola vez", async () => {
    const clock = manualClock();
    const redis = fakeRedis(clock);
    const store = new RedisLoginAttemptStore(redis);
    const [a, b] = await Promise.all([
        store.increment("auth:login:u:x", 1000),
        store.increment("auth:login:u:x", 1000),
    ]);
    assert.deepEqual([a.count, b.count].sort(), [1, 2]);
    clock.advance(400);
    assert.deepEqual(await store.read("auth:login:u:x"), { count: 2, ttlMs: 600 });
    await store.remove("auth:login:u:x");
    assert.deepEqual(await store.read("auth:login:u:x"), { count: 0, ttlMs: -2 });
});

void test("redis: solo se usan los tres scripts acotados a una clave y nunca KEYS ni FLUSH", async () => {
    const redis = fakeRedis(manualClock());
    const store = new RedisLoginAttemptStore(redis);
    await store.increment("auth:login:u:x", 1000);
    await store.read("auth:login:u:x");
    await store.remove("auth:login:u:x");
    assert.equal(new Set(redis.scripts).size, 3);
    for (const script of redis.scripts) assert.doesNotMatch(script, /FLUSH|KEYS\s*\(|'KEYS'/i);
    for (const key of redis.keys.keys()) assert.ok(key.startsWith("auth:login:"));
});

function fallbackSetup() {
    const clock = manualClock();
    const redis = fakeRedis(clock);
    const memory = new MemoryLoginAttemptStore(clock.now);
    const warnings: string[] = [];
    const store = new FallbackLoginAttemptStore({
        primary: new RedisLoginAttemptStore(redis),
        fallback: memory,
        isPrimaryUp: () => redis.state() === "up",
        warn: (message) => {
            warnings.push(message);
        },
    });
    return { clock, redis, memory, store, warnings };
}

void test("fallback: con Redis arriba se usa Redis y no la memoria", async () => {
    const { redis, memory, store } = fallbackSetup();
    await store.increment("auth:login:u:x", 1000);
    assert.equal(redis.keys.size, 1);
    assert.equal(memory.size, 0);
});

void test("fallback: Redis caído, con error o sin responder usa la memoria sin lanzar", async () => {
    const { redis, memory, store } = fallbackSetup();
    redis.up = false;
    assert.equal((await store.increment("a", 1000)).count, 1);
    redis.up = true;
    redis.failing = true;
    assert.equal((await store.increment("b", 1000)).count, 1);
    assert.equal(memory.size, 2);
    assert.equal(redis.keys.size, 0);
});

void test("fallback: al recuperarse Redis vuelve a usarse, con un warn por transición", async () => {
    const { redis, memory, store, warnings } = fallbackSetup();
    redis.failing = true;
    await store.increment("a", 1000);
    await store.increment("a", 1000);
    assert.equal(warnings.length, 1);
    redis.failing = false;
    await store.increment("c", 1000);
    assert.equal(redis.keys.size, 1);
    assert.equal(memory.size, 1);
    assert.equal(warnings.length, 2);
    await store.increment("c", 1000);
    assert.equal(warnings.length, 2);
});

void test("fallback: los contadores no se migran al conmutar", async () => {
    const { redis, store } = fallbackSetup();
    await store.increment("k", 1000);
    redis.failing = true;
    assert.equal((await store.increment("k", 1000)).count, 1);
});
