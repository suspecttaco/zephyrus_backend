import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { RedisCacheStore } from "../src/infrastructure/cache/redis-cache-store.js";
import { FakeRedisCache } from "./support/fake-redis-cache.js";

const TTL = 60_000;

function build() {
    const redis = new FakeRedisCache();
    return { redis, store: new RedisCacheStore(redis) };
}

void test("R5: token crea el alcance y la época con TTL y los renueva", async () => {
    const { redis, store } = build();
    const token = await store.token("cat", TTL);
    assert.match(token, /^[0-9a-f]{24}:[0-9a-f]{24}$/);
    assert.equal(redis.pttl("cache:ver:cat"), TTL);
    assert.equal(redis.pttl("cache:epoch"), TTL);
    redis.advance(40_000);
    assert.equal(await store.token("cat", TTL), token);
    assert.equal(redis.pttl("cache:ver:cat"), TTL);
    assert.equal(redis.pttl("cache:epoch"), TTL);
});

void test("R5: todo SET lleva PX mayor que cero y toda clave existente tiene TTL", async () => {
    const { redis, store } = build();
    const guard = { scope: "exp:g1", token: await store.token("exp:g1", TTL) };
    await store.put("cache:v1:expense:exp:g1:t:d", "valor", 1_000, guard);
    await store.bump("exp:g1", TTL);
    await store.bumpEpoch(TTL);
    assert.ok(redis.sets.length >= 5);
    for (const set of redis.sets) assert.ok(set.px !== undefined && set.px > 0, set.key);
    for (const key of redis.keys()) assert.ok(redis.pttl(key) > 0, key);
});

void test("R6: put condicional almacena con el token vigente y se descarta tras un bump", async () => {
    const { redis, store } = build();
    const guard = { scope: "cat", token: await store.token("cat", TTL) };
    assert.equal(await store.put("cache:v1:category:cat:t:d", "v", 1_000, guard), true);
    assert.equal(await store.get("cache:v1:category:cat:t:d"), "v");
    await store.bump("cat", TTL);
    assert.equal(await store.put("cache:v1:category:cat:t:e", "v", 1_000, guard), false);
    assert.equal(await store.get("cache:v1:category:cat:t:e"), undefined);
    assert.notEqual(await store.token("cat", TTL), guard.token);
    assert.equal(redis.pttl("cache:v1:category:cat:t:d"), 1_000);
});

void test("R6: dos bump seguidos dan tokens distintos y el último gana", async () => {
    const { store } = build();
    await Promise.all([store.bump("cat", TTL), store.bump("cat", TTL)]);
    const token = await store.token("cat", TTL);
    await store.bump("cat", TTL);
    assert.notEqual(await store.token("cat", TTL), token);
});

void test("R6: un token expirado genera otro y las entradas anteriores no resucitan", async () => {
    const { redis, store } = build();
    const guard = { scope: "cat", token: await store.token("cat", 1_000) };
    await store.put("cache:v1:category:cat:t:d", "v", 60_000, guard);
    redis.advance(1_001);
    const next = await store.token("cat", TTL);
    assert.notEqual(next, guard.token);
    assert.equal(await store.put("cache:v1:category:cat:t:e", "v", 1_000, guard), false);
});

void test("R6: rotar la época invalida los tokens ya emitidos de todos los alcances", async () => {
    const { store } = build();
    const guard = { scope: "cat", token: await store.token("cat", TTL) };
    await store.bumpEpoch(TTL);
    assert.equal(await store.put("cache:v1:category:cat:t:d", "v", 1_000, guard), false);
});

void test("R8: una respuesta inesperada de Redis lanza", async () => {
    const { redis, store } = build();
    redis.reply = { raro: true };
    await assert.rejects(() => store.token("cat", TTL), /unexpected redis reply/);
    await assert.rejects(() => store.get("k"), /unexpected redis reply/);
    await assert.rejects(() => store.put("k", "v", 1, { scope: "cat", token: "t" }), /unexpected redis reply/);
    await assert.rejects(() => store.bump("cat", TTL), /unexpected redis reply/);
    await assert.rejects(() => store.bumpEpoch(TTL), /unexpected redis reply/);
});

void test("R11: claves bajo cache:, solo eval y sin comandos de enumeración ni borrado masivo", () => {
    const dir = new URL("../src/infrastructure/cache/", import.meta.url).pathname;
    for (const file of readdirSync(dir)) {
        const text = readFileSync(join(dir, file), "utf8");
        assert.doesNotMatch(text, /FLUSH/, file);
        assert.doesNotMatch(text, /\.(scan|del)\(/i, file);
        for (const [, command] of text.matchAll(/redis\.call\('(\w+)'/g)) {
            assert.ok(["GET", "SET", "PEXPIRE"].includes(command), `${file}: ${command}`);
        }
    }
    const { redis } = build();
    return new RedisCacheStore(redis).token("cat", TTL).then(() => {
        for (const key of redis.keys()) assert.match(key, /^cache:/);
    });
});
