import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer } from "../../src/infrastructure/cache/index.js";
import { RedisCacheStore } from "../../src/infrastructure/cache/redis-cache-store.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createMemoryRepositories } from "../helpers.js";
import { startCachedApp } from "../support/cache-http-support.js";
import { counting } from "../support/counting-repositories.js";
import { newExpense, PAGE } from "../support/cache-harness.js";
import { UserRole } from "../../src/domain/enums.js";

const BASE_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
// Base lógica propia: las pruebas solo borran las claves que ellas mismas escribieron.
const REDIS_URL = new URL(BASE_URL).pathname.length > 1 ? BASE_URL : `${BASE_URL.replace(/\/$/, "")}/9`;
const CLOSED_URL = "redis://127.0.0.1:1";

function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = connect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

async function untilUp(connection: RedisConnection): Promise<void> {
    const deadline = Date.now() + 5000;
    while (connection.state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

let skip: string | false = false;
let handle: Singleton<RedisConnection> | undefined;
const known = new Set<string>();

// Registra las claves que toca cada script para borrarlas por nombre al terminar (sin FLUSH ni SCAN).
function recording(connection: RedisConnection): Pick<RedisConnection, "eval" | "state"> & { block: boolean } {
    const wrapper = {
        block: false,
        state: () => (wrapper.block ? ("down" as const) : connection.state()),
        eval(script: string, numKeys: number, ...args: (string | number)[]) {
            if (wrapper.block) return Promise.reject(new Error("redis not ready"));
            for (const key of args.slice(0, numKeys)) known.add(String(key));
            return connection.eval(script, numKeys, ...args);
        },
    };
    return wrapper;
}

async function pttl(key: string): Promise<number> {
    return Number(await live().eval("return redis.call('PTTL', KEYS[1])", 1, key));
}

function live(): RedisConnection {
    if (!handle) throw new Error("redis connection is not open");
    return handle.get();
}

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[cache-redis.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(live());
});

after(async () => {
    if (handle) {
        for (const key of known) await live().eval("return redis.call('DEL', KEYS[1])", 1, key);
        await handle.close();
    }
});

function layerOver(connection: Pick<RedisConnection, "eval" | "state">, env: Record<string, string> = {}) {
    const repos = createMemoryRepositories();
    const expenses = counting(repos.expenseRepository);
    const warnings: string[] = [];
    const layer = createCacheLayer({
        persistence: { ...repos, expenseRepository: expenses.repo },
        config: loadCacheConfig(env),
        redis: connection,
        warn: (message) => warnings.push(message),
    });
    return { repos, expenses, layer, warnings };
}

void test("Redis real: hit en la segunda lectura y toda clave escrita lleva TTL", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const connection = recording(live());
    const { expenses, layer } = layerOver(connection);
    const group = randomUUID();
    const repo = layer.repositories.expenseRepository;
    await layer.repositories.expenseRepository.save(newExpense(group));
    await repo.search({ ...PAGE, groupId: group });
    await repo.search({ ...PAGE, groupId: group });
    assert.equal(expenses.calls.search, 1);
    assert.equal(layer.health(), "up");
    assert.ok(known.size >= 3);
    for (const key of known) {
        const ttl = await pttl(key);
        assert.ok(ttl > 0, `${key} sin TTL (${String(ttl)})`);
    }
    const dataKey = [...known].find((key) => key.startsWith("cache:v1:expense"));
    assert.ok(dataKey);
    assert.ok((await pttl(dataKey)) <= 60_000);
});

void test("Redis real: el TTL corto expira la entrada de verdad", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const connection = recording(live());
    const { expenses, layer } = layerOver(connection, { CACHE_TTL_LIST_SECONDS: "1" });
    const group = randomUUID();
    const repo = layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: group });
    await repo.search({ ...PAGE, groupId: group });
    assert.equal(expenses.calls.search, 1);
    await pause(1200);
    await repo.search({ ...PAGE, groupId: group });
    assert.equal(expenses.calls.search, 2);
});

void test("Redis real: put condicional, bump y época", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const store = new RedisCacheStore(recording(live()));
    const scope = `exp:${randomUUID()}`;
    const first = { scope, token: await store.token(scope, 60_000) };
    assert.equal(await store.put(`cache:v1:expense:${scope}:x:1`, "a", 5_000, first), true);
    assert.equal(await store.get(`cache:v1:expense:${scope}:x:1`), "a");
    await store.bump(scope, 60_000);
    assert.equal(await store.put(`cache:v1:expense:${scope}:x:2`, "b", 5_000, first), false);
    assert.equal(await store.get(`cache:v1:expense:${scope}:x:2`), undefined);
    const second = { scope, token: await store.token(scope, 60_000) };
    assert.notEqual(second.token, first.token);
    await store.bumpEpoch(60_000);
    assert.equal(await store.put(`cache:v1:expense:${scope}:x:3`, "c", 5_000, second), false);
    assert.notEqual(await store.token(scope, 60_000), second.token);
});

void test("Redis real: una escritura invalida solo el hogar afectado", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const { expenses, layer } = layerOver(recording(live()));
    const [a, b] = [randomUUID(), randomUUID()];
    const repo = layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: a });
    await repo.search({ ...PAGE, groupId: b });
    await repo.save(newExpense(a));
    assert.equal((await repo.search({ ...PAGE, groupId: a })).total, 1);
    await repo.search({ ...PAGE, groupId: b });
    assert.equal(expenses.calls.search, 3);
});

void test("Redis real: invalidación perdida durante una caída no sirve la entrada anterior al volver", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const connection = recording(live());
    const { expenses, layer, warnings } = layerOver(connection);
    const group = randomUUID();
    const repo = layer.repositories.expenseRepository;
    await repo.save(newExpense(group, "viejo"));
    assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 1);
    connection.block = true;
    await repo.save(newExpense(group, "nuevo"));
    assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 2);
    assert.equal(layer.health(), "degraded");
    connection.block = false;
    assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 2);
    assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 2);
    const before = expenses.calls.search;
    await repo.search({ ...PAGE, groupId: group });
    assert.equal(expenses.calls.search, before, "recuperado: vuelve a haber hit");
    assert.equal(layer.health(), "up");
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /"event":"cache_fallback".*"state":"degraded"/);
    assert.match(warnings[1], /"event":"cache_fallback".*"state":"recovered"/);
});

void test("Redis caído (puerto cerrado): la API responde con datos de la base sin 5xx ni esperar de más", async () => {
    const config = loadRedisConfig({ REDIS_URL: CLOSED_URL });
    if (!config.enabled) throw new Error("closed url must enable redis");
    const dead = createRedisConnection(config);
    try {
        const { layer } = layerOver(dead.get());
        const group = randomUUID();
        const repo = layer.repositories.expenseRepository;
        const start = Date.now();
        await repo.save(newExpense(group));
        for (let i = 0; i < 3; i += 1) assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 1);
        assert.ok(Date.now() - start < 1500, `tardó ${String(Date.now() - start)} ms`);
        assert.equal(layer.health(), "degraded");
    } finally {
        await dead.close();
    }
});

void test("Redis real: cerrar la conexión a mitad de la ejecución degrada sin 5xx", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    const own = createRedisConnection(config);
    await untilUp(own.get());
    const { expenses, layer } = layerOver(recording(own.get()));
    const group = randomUUID();
    const repo = layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: group });
    await repo.search({ ...PAGE, groupId: group });
    assert.equal(expenses.calls.search, 1);
    await own.close();
    await repo.save(newExpense(group));
    assert.equal((await repo.search({ ...PAGE, groupId: group })).total, 1);
    assert.equal(layer.health(), "degraded");
});

void test("Redis real: API completa con createApp, invalidación por HTTP y X-Cache", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const app = await startCachedApp({ connection: recording(live()), withOutcomes: true });
    try {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const path = `/api/v1/gastos?grupo=${group.id}`;
        const first = await app.call("GET", path, ana);
        const second = await app.call("GET", path, ana);
        assert.deepEqual([first.headers.get("x-cache"), second.headers.get("x-cache")], ["MISS", "HIT"]);
        assert.deepEqual(second.body, first.body);
        const created = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "Cena",
            amountInCents: 500,
            date: "2026-11-05T12:00:00Z",
            split: [{ userId: ana.user.id, amountInCents: 500 }],
        });
        assert.equal(created.status, 201);
        const after = await app.call("GET", path, ana);
        assert.equal(after.headers.get("x-cache"), "MISS");
        assert.equal(after.body.total, 1);
        assert.equal((await app.call("GET", path)).status, 401);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${randomUUID()}`, admin)).status, 404);
        const health = await app.call("GET", "/api/v1/health");
        assert.equal((health.body.services as { cache: string }).cache, "up");
    } finally {
        await app.close();
    }
});
