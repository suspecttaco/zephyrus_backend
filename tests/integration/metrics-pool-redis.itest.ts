import { connect } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer, type CacheLayer } from "../../src/infrastructure/cache/index.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createPersistence, type Persistence } from "../../src/infrastructure/persistence.js";
import { startTestAppWith, type MemoryRepositories, type TestApp } from "../helpers.js";
import { defaultAuthDependencies } from "../support/app-auth-defaults.js";
import { makeUser } from "../support/auth-support.js";
import { openTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

const BASE_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const REDIS_URL = new URL(BASE_URL).pathname.length > 1 ? BASE_URL : `${BASE_URL.replace(/\/$/, "")}/9`;
const CLOSED_URL = "redis://127.0.0.1:1";
const TOKEN = "metrics-token-0123456789";
const POOL_MAX = 5;
const BURST = 50;

interface Reading {
    cache: {
        mode: string;
        health: string;
        hits: number;
        misses: number;
        errors: number;
        redis: { hits: number; misses: number };
        memory: { hits: number; misses: number };
    };
    pool: { max: number; total: number; idle: number; waiting: number; errors: number } | null;
}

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

const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

async function untilUp(connection: RedisConnection): Promise<void> {
    const deadline = Date.now() + 5000;
    while (connection.state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await pause(25);
    }
}

let skip: string | false = false;
let persistence: Persistence;
let handle: Singleton<RedisConnection> | undefined;
function live(): RedisConnection {
    if (!handle) throw new Error("redis connection is not open");
    return handle.get();
}
let closedHandle: Singleton<RedisConnection> | undefined;

before(async () => {
    const seeded = await openTestDataSource();
    await seeded.destroy();
    persistence = await createPersistence({
        driver: "postgres",
        databaseUrl: resolveTestDatabase().url,
        poolMax: POOL_MAX,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api-metrics-itest",
    });
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[metrics-pool-redis.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    await untilUp(handle.get());
});

after(async () => {
    await handle?.close();
    await closedHandle?.close();
    await persistence.close();
});

interface Fixture {
    app: TestApp;
    layer: CacheLayer;
    token: string;
}

async function start(redis: RedisConnection): Promise<Fixture> {
    const layer = createCacheLayer({
        persistence,
        config: loadCacheConfig({}),
        redis,
        warn: () => undefined,
    });
    const user = makeUser();
    await persistence.userRepository.save(user);
    const auth = defaultAuthDependencies(persistence.userRepository);
    // Persistence expone los mismos puertos que la memoria; el helper solo los tipa como memoria.
    const app = await startTestAppWith(persistence as unknown as MemoryRepositories, {
        auth,
        requestLogging: false,
        health: { cache: () => layer.health() },
        expenseCategoryRepository: layer.repositories.expenseCategoryRepository,
        unitOfWork: layer.unitOfWork,
        metrics: {
            token: TOKEN,
            read: () => ({
                cache: {
                    enabled: layer.health() !== "disabled",
                    mode: layer.mode(),
                    health: layer.health(),
                    ...layer.stats(),
                },
                pool: persistence.poolStats(),
            }),
        },
    });
    return { app, layer, token: (await auth.tokenService.sign(user.id)).accessToken };
}

async function metrics(app: TestApp): Promise<Reading> {
    const res = await fetch(`${app.baseURL}/api/v1/metricas/rendimiento`, {
        headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(res.status, 200);
    return (await res.json()) as Reading;
}

async function burst(fixture: Fixture): Promise<number[]> {
    const headers = { authorization: `Bearer ${fixture.token}` };
    // Cada limite distinto es otra clave de cache: la rafaga llega de verdad a Postgres.
    const requests = Array.from({ length: BURST }, async (_unused, index) => {
        const res = await fetch(`${fixture.app.baseURL}/api/v1/categoriagastos?page=1&limit=${String(index + 1)}`, {
            headers,
        });
        await res.arrayBuffer();
        return res.status;
    });
    return Promise.all(requests);
}

void test("pool real: total no pasa de max y waiting vuelve a 0 tras una rafaga de 50 lecturas", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const ownConfig = loadRedisConfig({ REDIS_URL });
    assert.ok(ownConfig.enabled);
    const own = createRedisConnection(ownConfig);
    const fixture = await start(own.get());
    try {
        const started = performance.now();
        const statuses = await burst(fixture);
        const elapsed = Math.round(performance.now() - started);
        assert.ok(statuses.every((status) => status === 200));
        await pause(200);
        const { pool } = await metrics(fixture.app);
        assert.ok(pool, "poolStats() devolvio null: el driver de TypeORM ya no expone el pool de pg");
        assert.equal(pool.max, POOL_MAX);
        assert.ok(pool.total <= pool.max, `total ${String(pool.total)} > max`);
        assert.ok(pool.idle <= pool.total);
        assert.equal(pool.waiting, 0);
        assert.equal(pool.errors, 0);
        console.log(`[metrics-pool-redis.itest] rafaga de ${String(BURST)} lecturas en ${String(elapsed)} ms`);
    } finally {
        await fixture.app.close();
        await own.close();
    }
});

void test("redis real: la segunda pasada de la rafaga suma 50 hits en redis y ninguno en memory", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const fixture = await start(live());
    try {
        await burst(fixture);
        const before = await metrics(fixture.app);
        assert.equal(before.cache.mode, "redis");
        assert.equal(before.cache.redis.hits + before.cache.redis.misses, BURST);
        await burst(fixture);
        const after = await metrics(fixture.app);
        assert.equal(after.cache.redis.hits - before.cache.redis.hits, BURST);
        assert.equal(after.cache.memory.hits, 0);
        assert.equal(after.cache.health, "up");
    } finally {
        await fixture.app.close();
    }
});

void test("redis caido: la rafaga no da 5xx, health es degraded, memory crece y redis no", async () => {
    const config = loadRedisConfig({ REDIS_URL: CLOSED_URL });
    if (!config.enabled) throw new Error("closed redis url must be enabled");
    closedHandle = createRedisConnection(config);
    closedHandle.get();
    const fixture = await start(closedHandle.get());
    try {
        const statuses = await burst(fixture);
        assert.ok(
            statuses.every((status) => status === 200),
            statuses.join(","),
        );
        await burst(fixture);
        const reading = await metrics(fixture.app);
        assert.equal(reading.cache.mode, "memory");
        assert.equal(reading.cache.health, "degraded");
        assert.equal(reading.cache.redis.hits, 0);
        assert.ok(reading.cache.memory.hits > 0);
        const health = (await (await fetch(`${fixture.app.baseURL}/api/v1/health`)).json()) as {
            services: { cache?: string };
        };
        assert.equal(health.services.cache, "degraded");
    } finally {
        await fixture.app.close();
    }
});
