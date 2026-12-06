import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPerfDatabaseName, resolvePerfDatabase } from "../scripts/perf/database.js";
import {
    buildUrls,
    evaluateAssertions,
    percentile,
    runLoad,
    summarizeLatencies,
    type LoadResult,
    type ScenarioResult,
} from "../scripts/perf/load-runner.js";
import { median, summarizePlan } from "../scripts/perf/plan-summary.js";

const SAMPLE_PLAN = [
    {
        Plan: {
            "Node Type": "Limit",
            "Plan Rows": 20,
            "Actual Rows": 20,
            "Actual Loops": 1,
            "Shared Hit Blocks": 30,
            "Shared Read Blocks": 4,
            Plans: [
                {
                    "Node Type": "Sort",
                    "Sort Method": "top-N heapsort",
                    "Plan Rows": 20,
                    "Actual Rows": 20,
                    "Actual Loops": 1,
                    Plans: [
                        {
                            "Node Type": "Bitmap Heap Scan",
                            "Relation Name": "liquidaciones",
                            "Plan Rows": 3600,
                            "Actual Rows": 1800,
                            "Actual Loops": 2,
                            Plans: [
                                {
                                    "Node Type": "Bitmap Index Scan",
                                    "Index Name": "ix_liquidaciones_grupo_id",
                                    "Plan Rows": 4000,
                                    "Actual Rows": 4000,
                                    "Actual Loops": 1,
                                },
                            ],
                        },
                    ],
                },
            ],
        },
        "Planning Time": 0.25,
        "Execution Time": 3.5,
    },
];

void test("el extractor de planes recorre el árbol y resume nodos, índices, orden y bloques", () => {
    const summary = summarizePlan(SAMPLE_PLAN);
    assert.deepEqual(
        summary.nodes.map((node) => node.type),
        ["Limit", "Sort", "Bitmap Heap Scan", "Bitmap Index Scan"],
    );
    assert.equal(summary.executionMs, 3.5);
    assert.equal(summary.planningMs, 0.25);
    assert.equal(summary.sharedHit, 30);
    assert.equal(summary.sharedRead, 4);
    assert.equal(summary.usesIndex("ix_liquidaciones_grupo_id"), true);
    assert.equal(summary.usesIndex("ix_gastos_grupo_fecha"), false);
    assert.equal(summary.usesAnyIndex(["otro", "ix_liquidaciones_grupo_id"]), true);
    assert.equal(summary.sortInputRows(), 3600);
    assert.equal(summary.limitInputRows(), 20);
    assert.equal(summary.nodes[2].rowsActual, 3600);
});

void test("hasSeqScanOn solo marca los Seq Scan de las tablas indicadas, incluidos los paralelos", () => {
    const plan = {
        Plan: {
            "Node Type": "Gather",
            Plans: [{ "Node Type": "Parallel Seq Scan", "Relation Name": "gastos", "Actual Rows": 1 }],
        },
    };
    const summary = summarizePlan(plan);
    assert.equal(summary.hasSeqScanOn(["gastos"]), true);
    assert.equal(summary.hasSeqScanOn(["liquidaciones"]), false);
    assert.equal(summarizePlan(SAMPLE_PLAN).hasSeqScanOn(["liquidaciones"]), false);
});

void test("la mediana de un número impar de medidas es el valor central", () => {
    assert.equal(median([9, 1, 5, 3, 7]), 5);
    assert.equal(median([]), 0);
});

void test("la guarda de nombre acepta solo bases de rendimiento o de pruebas", () => {
    assert.equal(assertPerfDatabaseName("backend_perf"), "backend_perf");
    assert.equal(assertPerfDatabaseName("backend_db_test"), "backend_db_test");
    for (const name of ["backend_db", "postgres", "Backend_perf", "perf", "backend-perf", "backend_perf; DROP"]) {
        assert.throws(() => assertPerfDatabaseName(name), /refusing to run/);
    }
});

void test("resolvePerfDatabase rechaza la base de la aplicación antes de abrir ninguna conexión", () => {
    assert.throws(
        () => resolvePerfDatabase({ PERF_DATABASE_URL: "postgres://u:p@localhost:5432/backend_db" }),
        /refusing to run/,
    );
    const target = resolvePerfDatabase({ PERF_DATABASE_URL: "postgres://u:p@localhost:5432/otra_perf" });
    assert.equal(target.database, "otra_perf");
    assert.match(target.maintenanceUrl, /\/postgres$/);
});

const FIXTURES = {
    hotGroupId: "11111111-1111-4111-8111-111111111111",
    averageGroupId: "22222222-2222-4222-8222-222222222222",
    categoryId: "c0000000-0000-4000-8000-000000000008",
};

function fakeFetch(outcome: (url: string, call: number) => { status?: number; cache?: string }): {
    impl: typeof fetch;
    calls: { url: string; authorization: string | null }[];
} {
    const calls: { url: string; authorization: string | null }[] = [];
    const impl = ((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);
        calls.push({ url, authorization: headers.get("authorization") });
        const { status = 200, cache } = outcome(url, calls.length);
        return Promise.resolve(new Response("{}", { status, headers: cache ? { "x-cache": cache } : {} }));
    }) as typeof fetch;
    return { impl, calls };
}

void test("el percentil usa el método de rango más cercano", () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(sorted, 50), 5);
    assert.equal(percentile(sorted, 95), 10);
    assert.equal(percentile(sorted, 10), 1);
    assert.equal(percentile([], 95), 0);
    assert.deepEqual(summarizeLatencies([30, 10, 20]), { p50: 20, p95: 30, p99: 30, max: 30 });
});

void test("las URLs de carga son deterministas con la misma semilla y cambian con otra", () => {
    const first = buildUrls(FIXTURES, 1, 60);
    assert.deepEqual(buildUrls(FIXTURES, 1, 60), first);
    assert.notDeepEqual(buildUrls(FIXTURES, 2, 60), first);
    assert.equal(new Set(first.map((url) => url.path)).size, 60);
    assert.ok(first.some((url) => url.listing === "gastos") && first.some((url) => url.listing === "liquidaciones"));
    assert.ok(first.some((url) => url.path.includes("page=10000")));
    assert.ok(first.some((url) => url.path.includes(FIXTURES.hotGroupId)));
    assert.ok(first.some((url) => url.path.includes(FIXTURES.averageGroupId)));
    assert.ok(first.some((url) => url.path.includes("categoria=")));
    assert.ok(first.some((url) => url.path.includes("mes=")));
    assert.ok(first.some((url) => url.path.includes("pendiente=")));
});

void test("runLoad calienta sin medir, cuenta estados y resultados de caché y envía el token", async () => {
    const { impl, calls } = fakeFetch((_url, call) => ({
        status: call === 8 ? 500 : 200,
        cache: call % 2 === 0 ? "HIT" : "MISS",
    }));
    const result = await runLoad({
        baseUrl: "http://perf.test",
        urls: ["/a", "/b", "/c"],
        token: "tok",
        concurrency: 1,
        requests: 10,
        warmup: 2,
        fetchImpl: impl,
    });
    assert.equal(calls.length, 12);
    assert.ok(calls.every((call) => call.authorization === "Bearer tok"));
    assert.equal(calls[0].url, "http://perf.test/a");
    assert.equal(result.requests, 10);
    assert.equal(result.latenciesMs.length, 10);
    assert.equal(result.statuses["200"], 9);
    assert.equal(result.statuses["500"], 1);
    assert.equal(result.errors, 1);
    assert.equal(result.cache.HIT + result.cache.MISS, 10);
});

void test("runLoad registra los fallos de red como errores sin abortar", async () => {
    const impl = (() => Promise.reject(new Error("socket hang up"))) as typeof fetch;
    const result = await runLoad({
        baseUrl: "http://perf.test",
        urls: ["/a"],
        token: "t",
        concurrency: 2,
        requests: 4,
        warmup: 0,
        fetchImpl: impl,
    });
    assert.equal(result.statuses.error, 4);
    assert.equal(result.errors, 4);
});

void test("runLoad por duración termina cuando el reloj supera el plazo", async () => {
    let clock = 0;
    const { impl } = fakeFetch(() => ({}));
    const result = await runLoad({
        baseUrl: "http://perf.test",
        urls: ["/a"],
        token: "t",
        concurrency: 1,
        durationMs: 5,
        warmup: 0,
        fetchImpl: impl,
        now: () => (clock += 1),
    });
    assert.ok(result.requests > 0 && result.requests < 10);
});

function load(latency: number, cache: Partial<LoadResult["cache"]>, statuses: Record<string, number>): LoadResult {
    const requests = Object.values(statuses).reduce((a, b) => a + b, 0);
    return {
        requests,
        errors: Object.entries(statuses)
            .filter(([s]) => !s.startsWith("2"))
            .reduce((a, [, c]) => a + c, 0),
        statuses,
        latenciesMs: Array.from({ length: requests }, () => latency),
        durationMs: 1000,
        cache: { HIT: 0, MISS: 0, BYPASS: 0, NONE: 0, ...cache },
    };
}

void test("la lógica de --assert exige p95 bajo el umbral, solo 2xx y la razón de aciertos esperada", () => {
    const ok: ScenarioResult[] = [
        { scenario: "A", listing: "gastos", load: load(20, {}, { "200": 10 }) },
        { scenario: "B", listing: "gastos", load: load(30, { MISS: 10 }, { "200": 10 }) },
        { scenario: "C", listing: "gastos", load: load(2, { HIT: 10 }, { "200": 10 }) },
        { scenario: "D", listing: "liquidaciones", load: load(3, { HIT: 10 }, { "200": 10 }) },
        { scenario: "E", listing: "gastos", load: load(4, { HIT: 5, BYPASS: 5 }, { "200": 8, "429": 2 }) },
    ];
    assert.deepEqual(evaluateAssertions(ok), []);

    const bad: ScenarioResult[] = [
        { scenario: "A", listing: "gastos", load: load(250, {}, { "200": 10 }) },
        { scenario: "A", listing: "liquidaciones", load: load(20, {}, { "200": 9, "500": 1 }) },
        { scenario: "B", listing: "gastos", load: load(30, { HIT: 10 }, { "200": 10 }) },
        { scenario: "C", listing: "gastos", load: load(2, { HIT: 5, MISS: 5 }, { "200": 10 }) },
        { scenario: "E", listing: "gastos", load: load(4, {}, { "200": 9, "503": 1 }) },
    ];
    const failures = evaluateAssertions(bad);
    assert.equal(failures.length, 5);
    assert.match(failures.join("\n"), /scenario A gastos: p95 250\.0 ms/);
    assert.match(failures.join("\n"), /scenario A liquidaciones: 1 unexpected/);
    assert.match(failures.join("\n"), /scenario B gastos: hit ratio 1\.00 above 0\.05/);
    assert.match(failures.join("\n"), /scenario C gastos: hit ratio 0\.50 below 0\.95/);
    assert.match(failures.join("\n"), /scenario E gastos: 1 unexpected/);
    assert.equal(evaluateAssertions(ok, 1).length, 5);
});
