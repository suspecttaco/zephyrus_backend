import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startPerfApi, type PerfApi } from "../support/perf-http.js";
import { openSeededPerf, type SeededPerf } from "../support/perf-support.js";

let perf: SeededPerf;
let api: PerfApi;

before(async () => {
    perf = await openSeededPerf("ci");
    api = await startPerfApi(perf, { cache: false });
});

after(async () => {
    await api.close();
    await perf.close();
});

interface Listing {
    name: string;
    path: (limit: number) => string;
    small: number;
    large: number;
}

function listings(): Listing[] {
    const { averageGroupId, participationExpenseId } = perf.fixtures;
    return [
        {
            name: "gastos",
            path: (limit) => `/api/v1/gastos?grupo=${averageGroupId}&limit=${String(limit)}`,
            small: 1,
            large: 100,
        },
        {
            name: "liquidaciones",
            path: (limit) => `/api/v1/liquidaciones?grupo=${averageGroupId}&limit=${String(limit)}`,
            small: 1,
            large: 100,
        },
        {
            name: "liquidacionpagos",
            path: (limit) => `/api/v1/liquidacionpagos?grupo=${averageGroupId}&limit=${String(limit)}`,
            small: 1,
            large: 100,
        },
        {
            name: "participaciongastos",
            path: (limit) => `/api/v1/participaciongastos?expenseId=${participationExpenseId}&limit=${String(limit)}`,
            small: 1,
            large: 2,
        },
        {
            name: "grupohogares",
            path: (limit) => `/api/v1/grupohogares?limit=${String(limit)}`,
            small: 1,
            large: 40,
        },
        {
            name: "categoriagastos",
            path: (limit) => `/api/v1/categoriagastos?limit=${String(limit)}`,
            small: 1,
            large: 20,
        },
    ];
}

// Usuario autenticado, autorización (membresía y hogar o el recurso), datos y conteo; gastos suma la del total del periodo y una por lote de participaciones, de categorías y de deudas del hogar.
const EXPECTED_STATEMENTS: Record<string, number> = {
    gastos: 9,
    liquidaciones: 5,
    liquidacionpagos: 5,
    participaciongastos: 6,
    grupohogares: 4,
    categoriagastos: 3,
};

void test("las sentencias por petición no dependen del tamaño de página en ningún listado", async () => {
    for (const listing of listings()) {
        const small = await api.get(listing.path(listing.small));
        const large = await api.get(listing.path(listing.large));
        assert.equal(small.status, 200, `${listing.name} ${JSON.stringify(small.body)}`);
        assert.equal(large.status, 200, listing.name);
        assert.equal(small.statements.length, large.statements.length, `${listing.name} varies with the page size`);
        assert.equal(large.statements.length, EXPECTED_STATEMENTS[listing.name], `${listing.name} statements`);
    }
});

void test("el listado de gastos compone las participaciones con una sola consulta por página de 100", async () => {
    const response = await api.get(`/api/v1/gastos?grupo=${perf.fixtures.averageGroupId}&limit=100`);
    const body = response.body as { data: unknown[] };
    assert.equal(body.data.length, 100);
    const participationQueries = response.statements.filter((statement) =>
        statement.query.includes('FROM "participaciones_gasto"'),
    );
    assert.equal(participationQueries.length, 1);
    assert.match(participationQueries[0].query, /"gasto_id" IN \(/);
});

void test("la página sin resultados fuera de rango cuenta una vez y la parcial no cuenta", async () => {
    const { averageGroupId } = perf.fixtures;
    const outOfRange = await api.get(`/api/v1/gastos?grupo=${averageGroupId}&limit=100&page=10000`);
    const counts = outOfRange.dataStatements.filter((statement) => /^\s*SELECT\s+COUNT\(/i.test(statement.query));
    assert.equal(counts.length, 1);
    assert.equal((outOfRange.body as { data: unknown[] }).data.length, 0);
    assert.ok((outOfRange.body as { total: number }).total > 0);
});
