import { test } from "node:test";
import assert from "node:assert/strict";
import { configureLogging } from "../src/application/logging/logger.js";
import { captureConsole } from "./support/auth-support.js";
import { startCachedApp, withCachedApp, type CachedApp } from "./support/cache-http-support.js";

const TOKEN = "metrics-token-0123456789";
const PATH = "/api/v1/metricas/rendimiento";

async function metrics(app: CachedApp, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) {
    return fetch(`${app.baseURL}${PATH}`, { headers });
}

async function warmReads(app: CachedApp, times: number): Promise<void> {
    const ana = await app.actor();
    const group = await app.seedGroup(ana.user);
    for (let i = 0; i < times; i += 1) {
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).status, 200);
        assert.equal((await app.call("GET", "/api/v1/categoriagastos?page=1&limit=5", ana)).status, 200);
    }
}

void test("R7: sin METRICS_TOKEN la ruta responde 404 igual que una ruta inexistente", async () => {
    await withCachedApp({}, async (app) => {
        const disabled = await fetch(`${app.baseURL}${PATH}`, { headers: { authorization: `Bearer ${TOKEN}` } });
        const missing = await fetch(`${app.baseURL}/api/v1/metricas/inexistente`, {
            headers: { authorization: `Bearer ${TOKEN}` },
        });
        assert.equal(disabled.status, missing.status);
        assert.equal(await disabled.text(), await missing.text());
    });
});

void test("R7: sin credencial responde 401 con WWW-Authenticate", async () => {
    await withCachedApp({ metricsToken: TOKEN }, async (app) => {
        const res = await metrics(app, {});
        assert.equal(res.status, 401);
        assert.equal(res.headers.get("www-authenticate"), "Bearer");
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, "unauthorized");
    });
});

void test("R7: un token distinto o de otra longitud responde 401", async () => {
    await withCachedApp({ metricsToken: TOKEN }, async (app) => {
        assert.equal((await metrics(app, { authorization: `Bearer ${TOKEN}x` })).status, 401);
        assert.equal((await metrics(app, { authorization: "Bearer x" })).status, 401);
        assert.equal((await metrics(app, { authorization: TOKEN })).status, 401);
    });
});

void test("R7: el JWT de un usuario no sirve como credencial de metricas", async () => {
    await withCachedApp({ metricsToken: TOKEN }, async (app) => {
        const ana = await app.actor();
        const res = await metrics(app, { authorization: `Bearer ${ana.token}` });
        assert.equal(res.status, 401);
    });
});

void test("R6/R7: con el token exacto responde 200, no-store y la forma exacta del cuerpo", async () => {
    await withCachedApp(
        { metricsToken: TOKEN, pool: { max: 10, total: 3, idle: 2, waiting: 0, errors: 0 } },
        async (app) => {
            const res = await metrics(app);
            assert.equal(res.status, 200);
            assert.equal(res.headers.get("cache-control"), "no-store");
            const body = (await res.json()) as Record<string, unknown>;
            assert.deepEqual(Object.keys(body), ["timestamp", "cache", "pool"]);
            assert.ok(!Number.isNaN(Date.parse(String(body.timestamp))));
            const cache = body.cache as Record<string, unknown>;
            assert.deepEqual(Object.keys(cache), [
                "enabled",
                "mode",
                "health",
                "hits",
                "misses",
                "bypass",
                "errors",
                "evictions",
                "hitRatio",
                "redis",
                "memory",
            ]);
            assert.deepEqual(Object.keys(cache.redis as object), ["hits", "misses", "hitRatio"]);
            assert.deepEqual(Object.keys(cache.memory as object), ["hits", "misses", "hitRatio"]);
            assert.deepEqual(body.pool, { driver: "postgres", max: 10, total: 3, idle: 2, waiting: 0, errors: 0 });
        },
    );
});

void test("R6: con el driver en memoria el pool es null", async () => {
    await withCachedApp({ metricsToken: TOKEN }, async (app) => {
        const body = (await (await metrics(app)).json()) as { pool: unknown };
        assert.equal(body.pool, null);
    });
});

void test("R4/R6: antes de cualquier lectura el hitRatio es null y no 0", async () => {
    await withCachedApp({ metricsToken: TOKEN, redis: true }, async (app) => {
        const { cache } = (await (await metrics(app)).json()) as {
            cache: { hitRatio: unknown; redis: { hitRatio: unknown } };
        };
        assert.equal(cache.hitRatio, null);
        assert.equal(cache.redis.hitRatio, null);
    });
});

void test("R3/R6: los contadores crecen tras lecturas cacheadas de categoriagastos y gastos", async () => {
    await withCachedApp({ metricsToken: TOKEN, redis: true }, async (app) => {
        await warmReads(app, 3);
        const { cache } = (await (await metrics(app)).json()) as {
            cache: {
                mode: string;
                hits: number;
                misses: number;
                hitRatio: number;
                redis: { hits: number; misses: number; hitRatio: number };
                memory: { hits: number };
            };
        };
        assert.equal(cache.mode, "redis");
        assert.equal(cache.misses, 2);
        assert.equal(cache.hits, 4);
        assert.deepEqual(cache.redis, { hits: 4, misses: 2, hitRatio: 0.6667 });
        assert.equal(cache.memory.hits, 0);
        assert.equal(cache.hitRatio, 0.6667);
    });
});

void test("R6: con Redis caido las lecturas siguen en 200, mode es memory y no crece redis", async () => {
    const app = await startCachedApp({ metricsToken: TOKEN, redis: true });
    try {
        if (app.redis) app.redis.up = false;
        await warmReads(app, 2);
        const body = (await (await metrics(app)).json()) as {
            cache: { mode: string; health: string; redis: { hits: number; misses: number }; memory: { hits: number } };
        };
        assert.equal(body.cache.mode, "memory");
        assert.equal(body.cache.health, "degraded");
        assert.deepEqual(body.cache.redis, { hits: 0, misses: 0, hitRatio: null });
        assert.equal(body.cache.memory.hits, 2);
    } finally {
        await app.close();
    }
});

void test("R6: con la cache desactivada enabled es false, health disabled y los contadores son 0", async () => {
    await withCachedApp({ metricsToken: TOKEN, env: { CACHE_ENABLED: "false" } }, async (app) => {
        await warmReads(app, 1);
        const { cache } = (await (await metrics(app)).json()) as Record<string, Record<string, unknown>>;
        assert.equal(cache.enabled, false);
        assert.equal(cache.mode, "memory");
        assert.equal(cache.health, "disabled");
        assert.equal(cache.hits, 0);
        assert.equal(cache.misses, 0);
        assert.equal(cache.hitRatio, null);
    });
});

void test("R6: los demas metodos reciben 405 con Allow", async () => {
    await withCachedApp({ metricsToken: TOKEN }, async (app) => {
        const res = await fetch(`${app.baseURL}${PATH}`, {
            method: "POST",
            headers: { authorization: `Bearer ${TOKEN}` },
        });
        assert.equal(res.status, 405);
        assert.equal(res.headers.get("allow"), "GET, HEAD");
    });
});

void test("R6/R7: la lectura no toca los repositorios ni Redis y la respuesta no contiene secretos ni claves de cache", async () => {
    await withCachedApp({ metricsToken: TOKEN, redis: true }, async (app) => {
        await warmReads(app, 1);
        const repoCalls = JSON.stringify([app.expenses.calls, app.categories.calls, app.settlements.calls]);
        const redisAttempts = app.redis?.attempts;
        const res = await metrics(app);
        const text = await res.text();
        assert.equal(JSON.stringify([app.expenses.calls, app.categories.calls, app.settlements.calls]), repoCalls);
        assert.equal(app.redis?.attempts, redisAttempts);
        assert.doesNotMatch(text, new RegExp(TOKEN));
        assert.doesNotMatch(text, /cache:v1|@|postgres:|redis:\/\//);
    });
});

void test("R7: el token de metricas, bueno o erroneo, no aparece en los logs de la peticion", async () => {
    const capture = captureConsole();
    configureLogging({ level: "debug" });
    let output = "";
    try {
        await withCachedApp({ metricsToken: TOKEN, requestLogging: true }, async (app) => {
            await metrics(app);
            await metrics(app, { authorization: `Bearer ${TOKEN}x` });
            await new Promise((resolve) => setTimeout(resolve, 50));
            output = capture.output();
        });
    } finally {
        configureLogging({ level: "info" });
        capture.restore();
    }
    assert.match(output, /metricas\/rendimiento/);
    assert.ok(!output.includes(TOKEN));
});
