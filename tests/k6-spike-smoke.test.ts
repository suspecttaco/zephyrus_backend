import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startCachedApp } from "./support/cache-http-support.js";

const ROOT = join(import.meta.dirname, "..");
const script = readFileSync(join(ROOT, "scripts", "k6_load_test.js"), "utf8");
const TOKEN = "metrics-token-0123456789";
const LABEL = "spike-smoke";
const k6Available = spawnSync("k6", ["version"], { encoding: "utf8" }).status === 0;

void test("R1: el escenario spike rampa a 250 VUs en 5 s, mantiene la meseta y baja a 0", () => {
    assert.match(script, /__ENV\.K6_SPIKE_RAMP \|\| "5s"/);
    assert.match(script, /__ENV\.K6_SPIKE_VUS \|\| 250/);
    assert.match(script, /__ENV\.K6_SPIKE_HOLD \|\| "10s"/);
    assert.match(script, /\{ duration: SPIKE_RAMP, target: SPIKE_VUS \}/);
    assert.match(script, /\{ duration: SPIKE_RAMP, target: 0 \}/);
});

void test("R1: el spike no se solapa con la carga sostenida cuando corren en secuencia", () => {
    assert.match(script, /30 \+ toSeconds\(SUSTAINED_DURATION\) \+ 15 \+ 10/);
    assert.match(script, /startTime: spikeStart/);
});

void test("R8: los umbrales del spike estan declarados y el hit ratio exige 0.8", () => {
    assert.match(script, /"http_req_failed\{scenario:spike\}": \["rate<0\.01"\]/);
    assert.match(script, /"http_5xx\{scenario:spike\}": \["count==0"\]/);
    assert.match(script, /pg_pool_errors: \["value==0"\]/);
    assert.match(script, /pg_pool_waiting_after_spike: \["value==0"\]/);
    assert.match(script, /pg_pool_within_max: \["rate==1"\]/);
    assert.match(script, /metrics_ok: \["rate==1"\]/);
    assert.match(script, /pg_pool_samples: \["count>=10"\]/);
    assert.match(script, /"http_req_duration\{name:metrics\}": \["p\(95\)<50"\]/);
    assert.match(script, /cache_hit_ratio: \["value>=0\.8"\]/);
    assert.match(script, /cache_mode_memory: \["rate==1"\]/);
});

void test("R8: el token de metricas llega por entorno y nunca se imprime", () => {
    assert.match(script, /__ENV\.K6_METRICS_TOKEN/);
    for (const [, message] of script.matchAll(/fail\(`([^`]*)`\)/g)) {
        assert.doesNotMatch(message, /\$\{METRICS_TOKEN\}/);
    }
    assert.doesNotMatch(script, /console\./);
});

void test("R1/R8: el pico solo lee y no escribe gastos", () => {
    const spike = script.slice(script.indexOf("export function spike"), script.indexOf("function readMetrics"));
    assert.match(spike, /readCycle\(data\)/);
    assert.doesNotMatch(spike, /postJson|http\.post/);
});

// Asincrono a proposito: spawnSync bloquearia el bucle de eventos y la app de la prueba no podria responder a k6.
function runK6(env: Record<string, string>): Promise<{ status: number | null; output: string }> {
    return new Promise((resolve) => {
        const child = spawn("k6", ["run", "--no-thresholds", "--quiet", "scripts/k6_load_test.js"], {
            cwd: ROOT,
            env: {
                ...process.env,
                K6_SCENARIO: "spike",
                K6_SPIKE_RAMP: "1s",
                K6_SPIKE_HOLD: "1s",
                K6_SPIKE_VUS: "10",
                K6_POOL_DRAIN_WAIT: "1",
                K6_REPORT_LABEL: LABEL,
                ...env,
            },
        });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
        const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
        child.on("close", (status) => {
            clearTimeout(timer);
            resolve({ status, output });
        });
    });
}

function cleanReports(): void {
    for (const extension of ["json", "md"])
        rmSync(join(ROOT, "perf", "reports", "k6", `${LABEL}.${extension}`), { force: true });
}

void test("R6/R11: el endpoint pide el token y devuelve la forma esperada con una API en memoria", async () => {
    const app = await startCachedApp({
        metricsToken: TOKEN,
        pool: { max: 10, total: 2, idle: 2, waiting: 0, errors: 0 },
    });
    try {
        const url = `${app.baseURL}/api/v1/metricas/rendimiento`;
        assert.equal((await fetch(url)).status, 401);
        const body = (await (await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as {
            cache: Record<string, unknown>;
            pool: Record<string, unknown>;
        };
        assert.equal(body.pool.max, 10);
        assert.ok("redis" in body.cache && "memory" in body.cache);
    } finally {
        await app.close();
    }
});

void test("R8/R11: k6 corre el spike corto contra la app en memoria y deja el reporte con la seccion de pico", async (t) => {
    if (!k6Available) {
        t.skip("k6 no esta en el PATH");
        return;
    }
    const app = await startCachedApp({
        metricsToken: TOKEN,
        redis: true,
        requestLogging: false,
        pool: { max: 10, total: 2, idle: 2, waiting: 0, errors: 0 },
    });
    try {
        const result = await runK6({ TARGET_URL: app.baseURL, K6_METRICS_TOKEN: TOKEN });
        assert.equal(result.status, 0, result.output);
        const report = JSON.parse(readFileSync(join(ROOT, "perf", "reports", "k6", `${LABEL}.json`), "utf8")) as {
            spike?: { pg_pool: { max: number }; http_5xx: number };
        };
        assert.equal(report.spike?.pg_pool.max, 10);
        assert.equal(report.spike.http_5xx, 0);
        assert.ok(!result.output.includes(TOKEN));
    } finally {
        cleanReports();
        await app.close();
    }
});

void test("R8: sin K6_METRICS_TOKEN el spike falla de inmediato con un mensaje claro", async (t) => {
    if (!k6Available) {
        t.skip("k6 no esta en el PATH");
        return;
    }
    const app = await startCachedApp({ metricsToken: TOKEN, requestLogging: false });
    try {
        const result = await runK6({ TARGET_URL: app.baseURL, K6_METRICS_TOKEN: "" });
        assert.notEqual(result.status, 0);
        assert.match(result.output, /falta K6_METRICS_TOKEN/);
    } finally {
        cleanReports();
        await app.close();
    }
});

void test("R8: con la API en memoria (sin pool) el spike falla pidiendo PERSISTENCE_DRIVER=postgres", async (t) => {
    if (!k6Available) {
        t.skip("k6 no esta en el PATH");
        return;
    }
    const app = await startCachedApp({ metricsToken: TOKEN, requestLogging: false });
    try {
        const result = await runK6({ TARGET_URL: app.baseURL, K6_METRICS_TOKEN: TOKEN });
        assert.notEqual(result.status, 0);
        assert.match(result.output, /PERSISTENCE_DRIVER=postgres/);
    } finally {
        cleanReports();
        await app.close();
    }
});
