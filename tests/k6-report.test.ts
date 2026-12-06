import { test } from "node:test";
import assert from "node:assert/strict";
// Módulo JS de k6 importado por ruta relativa, igual que lo hace k6: aquí solo se tipa lo que las pruebas leen.
import { buildReport as buildUntypedReport } from "../scripts/k6/report.js";

interface ReportJson {
    metrics: {
        http_reqs: { count: number };
        http_req_duration_ms: Record<string, number>;
        iterations: number;
        vus_max: number;
        writes: number;
        status_429: number;
        status_401: number;
        http_req_failed: { rate: number };
        checks: { fails: number };
    };
    thresholds: { passed: boolean }[];
    spike?: unknown;
}

const buildReport = buildUntypedReport as unknown as (
    summary: unknown,
    meta: unknown,
) => { json: ReportJson; markdown: string };

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.planted-token-payload.signature";
const EMAIL = "carga-secreta@example.test";
const UUID = "3d078cff-613e-431c-99fc-1a55d2995677";
const PASSWORD = "Planted-Pass-9";

function summary(passed: boolean) {
    return {
        metrics: {
            http_reqs: { values: { count: 1200, rate: 6.6667 } },
            http_req_duration: {
                values: { avg: 12.345, med: 10, "p(90)": 20, "p(95)": 25.678, "p(99)": 40, max: 90.1 },
                thresholds: { "p(95)<200": { ok: passed } },
            },
            http_req_failed: {
                values: { rate: 0.002, passes: 2, fails: 998 },
                thresholds: { "rate<0.01": { ok: true } },
            },
            checks: { values: { passes: 5000, fails: 3, rate: 0.9994 } },
            iterations: { values: { count: 240, rate: 1.3 } },
            vus_max: { values: { value: 100, min: 100, max: 100 } },
            k6_writes: { values: { count: 48 } },
            k6_status_429: { values: { count: 0 } },
            k6_status_401: { values: { count: 0 } },
        },
        setup_data: { token: TOKEN, groupId: UUID },
        env: { K6_EMAIL: EMAIL, K6_PASSWORD: PASSWORD },
        request: { headers: { Authorization: `Bearer ${TOKEN}` }, email: EMAIL, id: UUID },
    };
}

const META = {
    generatedAt: "2026-12-01T00:00:00.000Z",
    label: "unit",
    k6Version: "v2.4.0",
    profile: "100 VUs, meseta 3m",
    environment: "compose de prueba",
    dataset: "standard de prueba",
};

void test("R5: el reporte JSON trae las métricas agregadas del resumen", () => {
    const { json } = buildReport(summary(true), META);
    assert.equal(json.metrics.http_reqs.count, 1200);
    assert.equal(json.metrics.http_req_duration_ms["p(95)"], 25.68);
    assert.equal(json.metrics.iterations, 240);
    assert.equal(json.metrics.vus_max, 100);
    assert.equal(json.metrics.writes, 48);
    assert.equal(json.metrics.status_429, 0);
    assert.equal(json.metrics.status_401, 0);
    assert.equal(json.metrics.http_req_failed.rate, 0.002);
    assert.equal(json.metrics.checks.fails, 3);
});

void test("R5: el Markdown marca cada umbral como aprobado o fallido", () => {
    const passed = buildReport(summary(true), META);
    assert.deepEqual(
        passed.json.thresholds.map((t: { passed: boolean }) => t.passed),
        [true, true],
    );
    assert.match(passed.markdown, /\| http_req_duration \| `p\(95\)<200` \| aprobado \|/);
    const failed = buildReport(summary(false), META);
    assert.match(failed.markdown, /\| http_req_duration \| `p\(95\)<200` \| fallido \|/);
});

void test("R9: el Markdown declara entorno y dataset", () => {
    const { markdown } = buildReport(summary(true), META);
    assert.match(markdown, /## Entorno\n\ncompose de prueba/);
    assert.match(markdown, /## Dataset\n\nstandard de prueba/);
    assert.match(markdown, /Versión de k6: v2\.4\.0/);
});

void test("R6: token, correo, contraseña e identificadores plantados no aparecen en el reporte", () => {
    const { json, markdown } = buildReport(summary(true), META);
    const output = `${JSON.stringify(json)}\n${markdown}`;
    for (const secret of [TOKEN, EMAIL, PASSWORD, UUID, "Authorization", "Bearer"]) {
        assert.equal(output.includes(secret), false, `filtra ${secret.slice(0, 8)}`);
    }
});

interface SpikeReport {
    spike: {
        cache_hit_ratio: number | null;
        pg_pool: { total_peak: number; waiting_peak: number; waiting_after_spike: number };
    };
}

function spikeSummary() {
    const base = summary(true);
    return {
        ...base,
        metrics: {
            ...base.metrics,
            cache_hit_ratio: { values: { value: 0.9532 } },
            pg_pool_max: { values: { value: 10 } },
            pg_pool_total: { values: { max: 10, avg: 6 } },
            pg_pool_samples: { values: { count: 20 } },
            pg_pool_idle: { values: { max: 8 } },
            pg_pool_waiting: { values: { max: 37 } },
            pg_pool_waiting_after_spike: { values: { value: 0 } },
            pg_pool_errors: { values: { value: 0 } },
            metrics_ok: { values: { rate: 1 } },
            "http_req_duration{name:metrics}": { values: { "p(95)": 1.234 } },
            http_5xx: { values: { count: 0 } },
        },
    };
}

void test("R8: con metricas de pico el reporte agrega la seccion de cache y pool", () => {
    const { json, markdown } = buildReport(spikeSummary(), { ...META, title: "Prueba de pico con k6" });
    const { spike } = json as SpikeReport;
    assert.equal(spike.cache_hit_ratio, 0.9532);
    assert.equal(spike.pg_pool.total_peak, 10);
    assert.equal(spike.pg_pool.waiting_peak, 37);
    assert.equal(spike.pg_pool.waiting_after_spike, 0);
    assert.equal((json as { spike: { pool_samples: number } }).spike.pool_samples, 20);
    assert.match(markdown, /\| Muestras del pool durante el pico \(una por segundo\) \| 20 \|/);
    assert.match(markdown, /\(tasa, 1 = todas\) \| 1 \|/);
    assert.match(markdown, /\| Latencia de la lectura de métricas, p\(95\) \(ms\) \| 1\.23 \|/);
    assert.match(markdown, /^# Prueba de pico con k6: unit/);
    assert.match(markdown, /\| Cache Hit Ratio de Redis .* \| 95\.32 % \|/);
    assert.match(markdown, /\| Pool: en espera \(pico\) \| 37 \|/);
});

void test("R8: sin metricas de pico el reporte sostenido no cambia de forma", () => {
    const { json, markdown } = buildReport(summary(true), META);
    assert.equal("spike" in json, false);
    assert.doesNotMatch(markdown, /Pico: caché y pool/);
});

void test("R8: el reporte de pico tampoco filtra token, correo ni identificadores", () => {
    const { json, markdown } = buildReport(spikeSummary(), META);
    const output = `${JSON.stringify(json)}\n${markdown}`;
    for (const secret of [TOKEN, EMAIL, PASSWORD, UUID, "Authorization", "Bearer"]) {
        assert.equal(output.includes(secret), false, `filtra ${secret.slice(0, 8)}`);
    }
});

void test("R9: con Redis caido el reporte no inventa un Cache Hit Ratio", () => {
    const base = spikeSummary();
    const down = {
        ...base,
        metrics: {
            ...base.metrics,
            cache_hit_ratio: { values: { value: 0 } },
            cache_mode_memory: { values: { rate: 1 } },
        },
    };
    const { json, markdown } = buildReport(down, META);
    assert.equal((json as SpikeReport).spike.cache_hit_ratio, null);
    assert.match(markdown, /no aplica \(Redis caído, caché en memoria\)/);
});
