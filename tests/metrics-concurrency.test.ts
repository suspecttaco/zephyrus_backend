import { test } from "node:test";
import assert from "node:assert/strict";
import { PRIMARY_RETRY_COOLDOWN_MS } from "../src/infrastructure/cache/fallback-cache-store.js";
import { startCachedApp, type CachedApp } from "./support/cache-http-support.js";

const TOKEN = "metrics-token-0123456789";
const SPIKE = 250;

interface Reading {
    cache: {
        hits: number;
        misses: number;
        errors: number;
        mode: string;
        health: string;
        redis: { hits: number; misses: number };
        memory: { hits: number; misses: number };
    };
}

async function readMetrics(app: CachedApp): Promise<Reading> {
    const res = await fetch(`${app.baseURL}/api/v1/metricas/rendimiento`, {
        headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(res.status, 200);
    return (await res.json()) as Reading;
}

async function burst(app: CachedApp): Promise<{ statuses: number[] }> {
    const ana = await app.actor();
    const headers = { authorization: `Bearer ${ana.token}` };
    const reads = Array.from({ length: SPIKE }, async () => {
        const res = await fetch(`${app.baseURL}/api/v1/categoriagastos?page=1&limit=20`, { headers });
        await res.arrayBuffer();
        return res.status;
    });
    const probes = Array.from({ length: 20 }, async () => {
        await readMetrics(app);
    });
    const [statuses] = await Promise.all([Promise.all(reads), Promise.all(probes)]);
    return { statuses };
}

void test("R2/R9: 250 lecturas simultaneas no dan 5xx, los contadores suman 250 y el catalogo se carga una sola vez", async () => {
    const app = await startCachedApp({ metricsToken: TOKEN, redis: true });
    try {
        const { statuses } = await burst(app);
        assert.ok(statuses.every((status) => status === 200));
        const { cache } = await readMetrics(app);
        assert.equal(cache.hits + cache.misses, SPIKE);
        assert.equal(cache.redis.hits + cache.redis.misses, SPIKE);
        assert.equal(app.categories.calls.list, 1);
    } finally {
        await app.close();
    }
});

void test("R9: con Redis caido 250 lecturas simultaneas responden 200, redis.hits es 0 y la salud es degraded", async () => {
    const app = await startCachedApp({ metricsToken: TOKEN, redis: true });
    try {
        if (app.redis) app.redis.up = false;
        const { statuses } = await burst(app);
        assert.ok(statuses.every((status) => status === 200));
        const { cache } = await readMetrics(app);
        assert.equal(cache.redis.hits, 0);
        assert.equal(cache.memory.hits + cache.memory.misses, SPIKE);
        assert.equal(cache.mode, "memory");
        assert.equal(cache.health, "degraded");
    } finally {
        await app.close();
    }
});

void test("R9: si Redis cae a mitad de la rafaga el servicio sigue sirviendo sin 5xx y los errores crecen", async () => {
    const app = await startCachedApp({ metricsToken: TOKEN, redis: true });
    try {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const headers = { authorization: `Bearer ${ana.token}` };
        const first = Array.from({ length: 100 }, () =>
            fetch(`${app.baseURL}/api/v1/categoriagastos?page=1&limit=20`, { headers }),
        );
        const statuses = (await Promise.all(first)).map((res) => res.status);
        if (app.redis) app.redis.failure = new Error("connection lost");
        const second = Array.from({ length: 100 }, () =>
            fetch(`${app.baseURL}/api/v1/gastos?grupo=${group.id}`, { headers }),
        );
        statuses.push(...(await Promise.all(second)).map((res) => res.status));
        assert.ok(
            statuses.every((status) => status < 500),
            statuses.join(","),
        );
        assert.ok((await readMetrics(app)).cache.errors >= 1);
    } finally {
        await app.close();
    }
});

void test("R9: al volver Redis el modo regresa a redis sin reiniciar la aplicacion", async () => {
    const app = await startCachedApp({ metricsToken: TOKEN, redis: true });
    try {
        const ana = await app.actor();
        const headers = { authorization: `Bearer ${ana.token}` };
        if (app.redis) app.redis.up = false;
        await (await fetch(`${app.baseURL}/api/v1/categoriagastos?page=1&limit=3`, { headers })).arrayBuffer();
        assert.equal((await readMetrics(app)).cache.mode, "memory");
        if (app.redis) app.redis.up = true;
        // Pasado el enfriamiento de reintento (1 s) la primera lectura vuelve a consultar Redis.
        await new Promise((resolve) => setTimeout(resolve, PRIMARY_RETRY_COOLDOWN_MS + 100));
        await (await fetch(`${app.baseURL}/api/v1/categoriagastos?page=1&limit=4`, { headers })).arrayBuffer();
        const { cache } = await readMetrics(app);
        assert.equal(cache.mode, "redis");
        assert.equal(cache.health, "up");
        assert.ok(cache.redis.misses >= 1);
    } finally {
        await app.close();
    }
});
