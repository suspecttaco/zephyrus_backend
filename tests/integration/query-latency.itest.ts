import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { buildUrls, percentile } from "../../scripts/perf/load-runner.js";
import { buildCatalog } from "../../scripts/perf/query-catalog.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { startPerfApi, type PerfApi } from "../support/perf-http.js";
import { openSeededPerf, type SeededPerf } from "../support/perf-support.js";

const DEFAULT_BUDGET_MS = 200;
const WARMUP = 5;

function latencyBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
    const raw = env.PERF_LATENCY_BUDGET_MS;
    if (raw === undefined || raw === "") return DEFAULT_BUDGET_MS;
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(value) || value < 50 || value > 2000) {
        throw new Error("PERF_LATENCY_BUDGET_MS must be an integer between 50 and 2000");
    }
    // El presupuesto solo se puede subir: bajarlo localmente ocultaría una regresión.
    return Math.max(DEFAULT_BUDGET_MS, value);
}

const BUDGET_MS = latencyBudgetMs();

let perf: SeededPerf;
let plain: PerfApi;
let cached: PerfApi;

before(async () => {
    perf = await openSeededPerf("ci");
    plain = await startPerfApi(perf, { cache: false });
    cached = await startPerfApi(perf, { cache: true });
});

after(async () => {
    await plain.close();
    await cached.close();
    await perf.close();
});

async function measure(work: () => Promise<unknown>, runs: number): Promise<number[]> {
    for (let warm = 0; warm < WARMUP; warm += 1) await work();
    const samples: number[] = [];
    for (let run = 0; run < runs; run += 1) {
        const started = performance.now();
        await work();
        samples.push(performance.now() - started);
    }
    return samples.sort((a, b) => a - b);
}

function report(label: string, samples: readonly number[]): number {
    const p95 = percentile(samples, 95);
    console.log(
        `latency ${label}: p50 ${percentile(samples, 50).toFixed(2)} ms, p95 ${p95.toFixed(2)} ms (budget ${String(BUDGET_MS)} ms)`,
    );
    return p95;
}

function paths(): { gastos: string[]; liquidaciones: string[] } {
    const planned = buildUrls(perf.fixtures, 1, 40);
    return {
        gastos: planned.filter((url) => url.listing === "gastos").map((url) => url.path),
        liquidaciones: planned.filter((url) => url.listing === "liquidaciones").map((url) => url.path),
    };
}

void test("cada consulta del catálogo mantiene el p95 por debajo del presupuesto a nivel de repositorio", async () => {
    const repos = createPostgresRepositories(perf.dataSource);
    const slow: string[] = [];
    for (const entry of buildCatalog(perf.fixtures).filter((candidate) => candidate.automated)) {
        const samples = await measure(() => entry.run(repos), 30);
        if (percentile(samples, 95) >= BUDGET_MS) slow.push(`${entry.name} ${percentile(samples, 95).toFixed(1)} ms`);
    }
    assert.deepEqual(slow, []);
});

for (const mode of ["sin caché", "con caché"] as const) {
    void test(`los listados HTTP ${mode} responden sin 5xx con p95 por debajo del presupuesto`, async () => {
        const api = mode === "con caché" ? cached : plain;
        const urls = paths();
        for (const [listing, listingPaths] of Object.entries(urls)) {
            let index = 0;
            const statuses = new Set<number>();
            const samples = await measure(async () => {
                const response = await api.get(listingPaths[index++ % listingPaths.length]);
                statuses.add(response.status);
            }, 50);
            assert.deepEqual([...statuses], [200], `${listing} ${mode}`);
            assert.ok(report(`${listing} ${mode}`, samples) < BUDGET_MS);
        }
    });
}

void test("con caché la segunda lectura devuelve los mismos datos y no emite sentencias sobre las tablas de datos", async () => {
    const { averageGroupId } = perf.fixtures;
    for (const path of [
        `/api/v1/gastos?grupo=${averageGroupId}&limit=50&page=3`,
        `/api/v1/liquidaciones?grupo=${averageGroupId}&pendiente=true&limit=30`,
    ]) {
        const first = await cached.get(path);
        const second = await cached.get(path);
        assert.equal(first.status, 200);
        assert.ok(first.dataStatements.length > 0, `${path} should read the database the first time`);
        assert.deepEqual(second.body, first.body);
        assert.deepEqual(
            second.dataStatements.map((statement) => statement.query),
            [],
        );
    }
});

void test("la peor página permitida responde 200 vacía con el total correcto y dentro del presupuesto", async () => {
    const { averageGroupId } = perf.fixtures;
    const first = (await plain.get(`/api/v1/gastos?grupo=${averageGroupId}&limit=100`)).body as { total: number };
    const worst = `/api/v1/gastos?grupo=${averageGroupId}&limit=100&page=10000`;
    const samples = await measure(async () => {
        const response = await plain.get(worst);
        const body = response.body as { data: unknown[]; total: number };
        assert.equal(response.status, 200);
        assert.deepEqual(body.data, []);
        assert.equal(body.total, first.total);
    }, 20);
    assert.ok(report("peor página", samples) < BUDGET_MS);
});

void test("el presupuesto acepta solo enteros de 50 a 2000 y nunca baja de 200", () => {
    assert.equal(latencyBudgetMs({}), 200);
    assert.equal(latencyBudgetMs({ PERF_LATENCY_BUDGET_MS: "500" }), 500);
    assert.equal(latencyBudgetMs({ PERF_LATENCY_BUDGET_MS: "100" }), 200);
    for (const bad of ["49", "2001", "abc", "1.5", "-1"]) {
        assert.throws(() => latencyBudgetMs({ PERF_LATENCY_BUDGET_MS: bad }), /PERF_LATENCY_BUDGET_MS/);
    }
});
