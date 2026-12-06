import { test } from "node:test";
import assert from "node:assert/strict";
import {
    FallbackCacheStore,
    MAX_PENDING_SCOPES,
    PRIMARY_RETRY_COOLDOWN_MS,
} from "../src/infrastructure/cache/fallback-cache-store.js";
import { MemoryCacheStore } from "../src/infrastructure/cache/memory-cache-store.js";
import { RedisCacheStore } from "../src/infrastructure/cache/redis-cache-store.js";
import { FakeRedisCache } from "./support/fake-redis-cache.js";

const TTL = 60_000;

function build(options: { withRedis?: boolean } = {}) {
    const redis = new FakeRedisCache();
    const memory = new MemoryCacheStore({ maxEntries: 500, memoryTtlMs: 30_000, clock: () => redis.now });
    const warnings: string[] = [];
    let errors = 0;
    const store = new FallbackCacheStore({
        primary: options.withRedis === false ? undefined : new RedisCacheStore(redis),
        fallback: memory,
        isPrimaryUp: () => redis.state() === "up",
        warn: (message) => warnings.push(message),
        now: () => redis.now,
        onError: () => {
            errors += 1;
        },
    });
    return { redis, memory, store, warnings, errors: () => errors };
}

async function cached(store: FallbackCacheStore, scope: string, suffix: string, value = "v") {
    const token = await store.token(scope, TTL);
    const key = `cache:v1:category:${scope}:${token}:${suffix}`;
    assert.equal(await store.put(key, value, 1_000, { scope, token }), true);
    return { token, key };
}

void test("R8: con Redis up se usa Redis y el modo es redis", async () => {
    const { redis, store } = build();
    const { key } = await cached(store, "cat", "d");
    assert.equal(await store.get(key), "v");
    assert.equal(store.mode(), "redis");
    assert.ok(redis.keys().some((k) => k.startsWith("cache:v1:")));
});

void test("R8: sin Redis configurado todo va a memoria sin avisos ni errores", async () => {
    const { store, warnings, errors } = build({ withRedis: false });
    const { key } = await cached(store, "cat", "d");
    assert.equal(await store.get(key), "v");
    assert.equal(store.mode(), "memory");
    assert.deepEqual(warnings, []);
    assert.equal(errors(), 0);
});

void test("R8: Redis caído, con error o respuesta inesperada degrada a memoria sin lanzar", async () => {
    for (const break_ of [
        (redis: FakeRedisCache) => {
            redis.up = false;
        },
        (redis: FakeRedisCache) => {
            redis.failure = new Error("redis eval timed out");
        },
        (redis: FakeRedisCache) => {
            redis.reply = { raro: true };
        },
    ]) {
        const { redis, store } = build();
        break_(redis);
        const { key } = await cached(store, "cat", "d");
        assert.equal(await store.get(key), "v");
        assert.ok(key.includes(":m-"));
    }
});

void test("R8: un único warn por transición degraded y recovered", async () => {
    const { redis, store, warnings } = build();
    redis.up = false;
    for (let i = 0; i < 5; i += 1) await store.token("cat", TTL);
    assert.equal(warnings.length, 1);
    redis.up = true;
    for (let i = 0; i < 5; i += 1) await store.token("cat", TTL);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /"event":"cache_fallback".*"state":"degraded"/);
    assert.match(warnings[1], /"event":"cache_fallback".*"state":"recovered"/);
    assert.ok(warnings.every((message) => !message.includes("redis://")));
});

void test("R8: el token se usa con el almacén que lo emitió; si el origen cae, get no devuelve nada y put es false", async () => {
    const { redis, store } = build();
    const { token, key } = await cached(store, "cat", "d");
    redis.up = false;
    assert.equal(await store.get(key), undefined);
    assert.equal(await store.put(`${key}x`, "v", 1_000, { scope: "cat", token }), false);
    assert.equal(await store.get("sin-origen"), undefined);
});

void test("R8: un fallo del primario al contar errores incrementa el contador", async () => {
    const { redis, store, errors } = build();
    redis.failure = new Error("boom");
    await store.token("cat", TTL);
    assert.equal(errors(), 1);
});

void test("R8: invalidación fallida en Redis: no se sirve la entrada anterior tras recuperarse", async () => {
    const { redis, store } = build();
    const before = await cached(store, "cat", "d", "viejo");
    redis.failure = new Error("redis eval timed out");
    await store.bump("cat", TTL);
    assert.equal(store.mode(), "memory");
    redis.failure = undefined;
    redis.advance(PRIMARY_RETRY_COOLDOWN_MS);
    const token = await store.token("cat", TTL);
    const key = `cache:v1:category:cat:${token}:d`;
    assert.ok(token.startsWith("r-"), "tras reintentar la invalidación vuelve a Redis");
    assert.notEqual(token, before.token);
    assert.equal(await store.get(key), undefined);
    assert.equal(store.mode(), "redis");
});

void test("R8: mientras la invalidación pendiente no se pueda repetir, las lecturas siguen en memoria", async () => {
    const { redis, store } = build();
    redis.failure = new Error("redis eval timed out");
    await store.bump("cat", TTL);
    const token = await store.token("cat", TTL);
    assert.ok(token.startsWith("m-"));
    assert.equal(store.mode(), "memory");
});

void test("R8: con Redis caído durante la escritura y vuelto a levantar, la primera lectura no devuelve lo anterior", async () => {
    const { redis, store } = build();
    const before = await cached(store, "exp:g1", "d", "viejo");
    redis.up = false;
    await store.bump("exp:g1", TTL);
    redis.up = true;
    const token = await store.token("exp:g1", TTL);
    assert.notEqual(token, before.token);
    assert.equal(await store.get(`cache:v1:category:exp:g1:${token}:d`), undefined);
});

void test("R8: si los pendientes se desbordan se rota la época y ninguna entrada vieja es válida", async () => {
    const { redis, store } = build();
    const before = await cached(store, "cat", "d", "viejo");
    redis.up = false;
    for (let i = 0; i <= MAX_PENDING_SCOPES; i += 1) await store.bump(`exp:${String(i)}`, TTL);
    redis.up = true;
    const token = await store.token("cat", TTL);
    assert.notEqual(token, before.token);
    assert.equal(await store.put(before.key, "viejo", 1_000, { scope: "cat", token: before.token }), false);
    assert.equal(store.mode(), "redis");
});

void test("R8: la recuperación vuelve a usar Redis", async () => {
    const { redis, store } = build();
    redis.up = false;
    assert.ok((await store.token("cat", TTL)).startsWith("m-"));
    redis.up = true;
    assert.ok((await store.token("cat", TTL)).startsWith("r-"));
    assert.equal(store.mode(), "redis");
});

void test("R8: la invalidación se aplica siempre a la memoria", async () => {
    const { store } = build({ withRedis: false });
    const first = await store.token("cat", TTL);
    await store.bump("cat", TTL);
    assert.notEqual(await store.token("cat", TTL), first);
});

void test("R8: tras un fallo de Redis colgado no se vuelve a intentar durante el enfriamiento y luego sí", async () => {
    const { redis, store } = build();
    redis.failure = new Error("redis eval timed out");
    for (let i = 0; i < 10; i += 1) await store.token("cat", TTL);
    assert.equal(redis.attempts, 1);
    redis.advance(PRIMARY_RETRY_COOLDOWN_MS - 1);
    await store.token("cat", TTL);
    assert.equal(redis.attempts, 1);
    redis.advance(1);
    await store.token("cat", TTL);
    assert.equal(redis.attempts, 2);
    redis.failure = undefined;
    redis.advance(PRIMARY_RETRY_COOLDOWN_MS);
    assert.ok((await store.token("cat", TTL)).startsWith("r-"));
});
