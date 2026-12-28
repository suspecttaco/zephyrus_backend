import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import { percentile } from "../../scripts/perf/load-runner.js";
import { explainWithRunner } from "../../scripts/perf/explain-engine.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const DEFAULT_BUDGET_MS = 2000;
const WARMUP = 3;
const RUNS = 15;
const GROUPS = 64;
const BUDGETS = 6000;
const CATEGORIES = 1200;
const SORTS = ["id", "periodStart", "limitAmountInCents", "createdAt"] as const;

function latencyBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
    const raw = env.PERF_BUDGETS_LATENCY_MS;
    if (raw === undefined || raw === "") return DEFAULT_BUDGET_MS;
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(value) || value < 50 || value > DEFAULT_BUDGET_MS) {
        throw new Error("PERF_BUDGETS_LATENCY_MS must be an integer between 50 and 2000");
    }
    return value;
}

const BUDGET_MS = latencyBudgetMs();

interface Captured {
    query: string;
    parameters: unknown[];
}

let migrated: DataSource;
let observed: DataSource;
let server: Server;
let baseUrl = "";
let token = "";
let captured: Captured[] = [];
let heavyGroup = "";
let averageGroup = "";
let busyCategory = "";

function ignore(): void {
    return undefined;
}

before(async () => {
    migrated = await openTestDataSource();
    await createPostgresBackend(migrated);
    await seedSynthetic();
    observed = await connectTestDataSource({
        logging: ["query"],
        logger: {
            logQuery(query: string, parameters?: unknown[]) {
                captured.push({ query, parameters: parameters ?? [] });
            },
            logQueryError: ignore,
            logQuerySlow: ignore,
            logSchemaBuild: ignore,
            logMigration: ignore,
            log: ignore,
        },
    });
    const repos = createPostgresRepositories(observed);
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    await migrated.query(`UPDATE users SET role = 'SYSTEM_ADMIN' WHERE id = $1`, [DEMO_USER_ID]);
    token = (await tokenService.sign(DEMO_USER_ID)).accessToken;
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind test server");
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
});

after(async () => {
    await new Promise<void>((resolve) => {
        server.close(() => {
            resolve();
        });
        server.closeAllConnections();
    });
    await observed.destroy();
    await migrated.destroy();
});

async function seedSynthetic(): Promise<void> {
    await migrated.query(
        `INSERT INTO categorias_gasto (id, nombre, creado_en, actualizado_en)
         SELECT gen_random_uuid(), 'Categoria sintetica ' || n || CASE WHEN n % 7 = 0 THEN ' de hogar' ELSE '' END, now(), now()
         FROM generate_series(1, ${String(CATEGORIES)}) AS n`,
    );
    await migrated.query(
        `INSERT INTO grupos_hogar (id, nombre, creado_por, creado_en, actualizado_en)
         SELECT gen_random_uuid(), 'Hogar sintetico ' || n, $1, now(), now()
         FROM generate_series(1, ${String(GROUPS)}) AS n`,
        [DEMO_USER_ID],
    );
    // El hogar 1 concentra una quinta parte de los presupuestos; el resto se reparte de forma pareja.
    await migrated.query(
        `WITH g AS (SELECT array_agg(id ORDER BY seq) AS ids FROM grupos_hogar WHERE nombre LIKE 'Hogar sintetico%'),
              c AS (SELECT array_agg(id ORDER BY seq) AS ids FROM categorias_gasto WHERE nombre LIKE 'Categoria sintetica%')
         INSERT INTO presupuestos (id, grupo_id, categoria_id, creado_por, monto_limite_centavos, periodo_inicio, periodo_fin, creado_en)
         SELECT gen_random_uuid(),
                g.ids[CASE WHEN n % 5 = 0 THEN 1 ELSE 1 + (n % ${String(GROUPS)}) END],
                c.ids[1 + (n * 7) % ${String(CATEGORIES)}],
                $1, 1000 + n,
                timestamptz '2024-01-01T06:00:00Z' + (n % 36) * interval '1 month',
                timestamptz '2024-01-01T06:00:00Z' + ((n % 36) + 1) * interval '1 month',
                timestamptz '2026-01-01T00:00:00Z' + n * interval '1 minute'
         FROM generate_series(1, ${String(BUDGETS)}) AS n, g, c`,
        [DEMO_USER_ID],
    );
    await migrated.query("ANALYZE presupuestos");
    await migrated.query("ANALYZE categorias_gasto");
    const [heavy] = await migrated.query<{ grupo_id: string; total: string }[]>(
        `SELECT grupo_id, count(*) AS total FROM presupuestos GROUP BY grupo_id ORDER BY total DESC LIMIT 1`,
    );
    heavyGroup = heavy.grupo_id;
    const [average] = await migrated.query<{ grupo_id: string }[]>(
        `SELECT grupo_id FROM presupuestos WHERE grupo_id <> $1 GROUP BY grupo_id HAVING count(*) BETWEEN 20 AND 90 ORDER BY grupo_id LIMIT 1`,
        [heavyGroup],
    );
    averageGroup = average.grupo_id;
    await migrated.query(
        `INSERT INTO miembros_grupo (grupo_id, usuario_id, rol, unido_en)
         SELECT unnest($1::uuid[]), $2, 'MEMBER', now()`,
        [[heavyGroup, averageGroup], DEMO_USER_ID],
    );
    const [category] = await migrated.query<{ categoria_id: string }[]>(
        `SELECT categoria_id FROM presupuestos WHERE grupo_id = $1 GROUP BY categoria_id ORDER BY count(*) DESC, categoria_id LIMIT 1`,
        [heavyGroup],
    );
    busyCategory = category.categoria_id;
}

async function get(path: string): Promise<{ status: number; body: { data: unknown[]; total: number } }> {
    const response = await fetch(`${baseUrl}${path}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: response.status, body: (await response.json()) as { data: unknown[]; total: number } };
}

const results: { label: string; p95: number }[] = [];

async function measure(label: string, path: string): Promise<void> {
    for (let warm = 0; warm < WARMUP; warm += 1) assert.equal((await get(path)).status, 200, label);
    const samples: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
        const started = performance.now();
        assert.equal((await get(path)).status, 200, label);
        samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p95 = percentile(samples, 95);
    results.push({ label, p95 });
    assert.ok(p95 < BUDGET_MS, `${label}: p95 ${p95.toFixed(1)} ms is not under ${String(BUDGET_MS)} ms`);
}

void test("el conjunto sintético cumple el tamaño exigido: 5000 presupuestos, 50 hogares y 1000 categorías", async () => {
    const [counts] = await migrated.query<{ budgets: string; groups: string; categories: string }[]>(
        `SELECT (SELECT count(*) FROM presupuestos) AS budgets,
                (SELECT count(DISTINCT grupo_id) FROM presupuestos) AS groups,
                (SELECT count(*) FROM categorias_gasto) AS categories`,
    );
    assert.ok(Number(counts.budgets) >= 5000);
    assert.ok(Number(counts.groups) >= 50);
    assert.ok(Number(counts.categories) >= 1000);
});

void test("cada combinación de filtro y orden de GET /presupuestos responde por debajo del presupuesto", async () => {
    for (const [name, group] of [
        ["hogar pesado", heavyGroup],
        ["hogar promedio", averageGroup],
    ] as const) {
        const base = `/api/v1/presupuestos?grupo=${group}`;
        await measure(`${name}: solo grupo`, base);
        await measure(`${name}: categoria`, `${base}&categoria=${busyCategory}`);
        await measure(`${name}: mes`, `${base}&mes=2025-06`);
        await measure(`${name}: categoria y mes`, `${base}&categoria=${busyCategory}&mes=2025-06`);
        await measure(`${name}: limit 100`, `${base}&limit=100`);
        for (const sortBy of SORTS) {
            for (const order of ["asc", "desc"]) {
                await measure(`${name}: sortBy ${sortBy} ${order}`, `${base}&sortBy=${sortBy}&order=${order}&limit=50`);
            }
        }
        const first = await get(`${base}&limit=20`);
        const lastPage = Math.ceil(first.body.total / 20);
        await measure(`${name}: página 2`, `${base}&limit=20&page=2`);
        await measure(`${name}: última página`, `${base}&limit=20&page=${String(lastPage)}`);
        await measure(`${name}: página vacía`, `${base}&limit=20&page=${String(lastPage + 5)}`);
    }
    const peak = [...results].sort((a, b) => b.p95 - a.p95)[0];
    console.log(
        `latency presupuestos: ${String(results.length)} combinaciones, peor p95 ${peak.p95.toFixed(2)} ms (${peak.label}), límite ${String(BUDGET_MS)} ms`,
    );
});

void test("cada combinación de GET /categoriagastos?q= responde por debajo del presupuesto", async () => {
    const before = results.length;
    await measure("categorias q parcial", "/api/v1/categoriagastos?q=sintetica");
    await measure("categorias q con número", "/api/v1/categoriagastos?q=sintetica%201199&sortBy=name&order=asc");
    await measure("categorias q sin resultados", "/api/v1/categoriagastos?q=zzz-sin-coincidencias");
    await measure("categorias q y orden", "/api/v1/categoriagastos?q=hogar&sortBy=createdAt&order=desc&limit=100");
    await measure("categorias q página media", "/api/v1/categoriagastos?q=sintetica&limit=50&page=10");
    await measure("categorias q con comodines", "/api/v1/categoriagastos?q=%25_%5C");
    const peak = results.slice(before).sort((a, b) => b.p95 - a.p95)[0];
    console.log(
        `latency categorias q: ${String(results.length - before)} combinaciones, peor p95 ${peak.p95.toFixed(2)} ms (${peak.label}), límite ${String(BUDGET_MS)} ms`,
    );
});

async function explainWithoutSeqScan(statement: Captured): Promise<ReturnType<typeof explainWithRunner>> {
    const runner = observed.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
        await runner.query("SET LOCAL enable_seqscan = off");
        return await explainWithRunner(runner, statement, { analyze: false });
    } finally {
        await runner.rollbackTransaction();
        await runner.release();
    }
}

async function captureSearch(
    query: Parameters<ReturnType<typeof createPostgresRepositories>["budgetRepository"]["search"]>[0],
) {
    const repos = createPostgresRepositories(observed);
    captured = [];
    const page = await repos.budgetRepository.search(query);
    return { page, statements: captured.filter((statement) => /^\s*SELECT\b/i.test(statement.query)) };
}

void test("R9: la búsqueda de presupuestos usa ix_presupuestos_grupo_periodo y no recorre la tabla (enable_seqscan = off)", async () => {
    const variants = [
        { groupId: heavyGroup },
        { groupId: heavyGroup, categoryId: busyCategory },
        { groupId: averageGroup, from: new Date("2025-06-01T06:00:00Z"), to: new Date("2025-07-01T06:00:00Z") },
        { groupId: averageGroup, sortBy: "limitAmountInCents" as const, order: "asc" as const },
    ];
    for (const variant of variants) {
        const { statements } = await captureSearch({ page: 1, limit: 20, ...variant });
        const data = statements.find((statement) => !/^\s*SELECT\s+COUNT\(/i.test(statement.query));
        assert.ok(data, JSON.stringify(variant));
        assert.match(data.query, /"presupuestos"/);
        const plan = await explainWithoutSeqScan(data);
        assert.equal(plan.hasSeqScanOn(["presupuestos"]), false, JSON.stringify(variant));
        // Con categoría el planificador puede preferir el índice de categoría, más selectivo; ambos evitan el barrido.
        const expected =
            "categoryId" in variant
                ? ["ix_presupuestos_grupo_periodo", "ix_presupuestos_categoria_id"]
                : ["ix_presupuestos_grupo_periodo"];
        assert.equal(plan.usesAnyIndex(expected), true, JSON.stringify(variant));
    }
});

void test("R9: una página parcial se resuelve con una sola sentencia y una llena añade el conteo", async () => {
    const partial = await captureSearch({ page: 1, limit: 100, groupId: averageGroup });
    assert.ok(partial.page.items.length > 0 && partial.page.items.length < 100);
    assert.equal(partial.page.total, partial.page.items.length);
    assert.equal(partial.statements.length, 1);
    const full = await captureSearch({ page: 1, limit: 5, groupId: heavyGroup });
    assert.equal(full.page.items.length, 5);
    assert.equal(full.statements.filter((statement) => /^\s*SELECT\s+COUNT\(/i.test(statement.query)).length, 1);
});

void test("el presupuesto de latencia acepta enteros de 50 a 2000 y por defecto vale 2000", () => {
    assert.equal(latencyBudgetMs({}), 2000);
    assert.equal(latencyBudgetMs({ PERF_BUDGETS_LATENCY_MS: "500" }), 500);
    for (const bad of ["49", "2001", "abc", "1.5", "-1"]) {
        assert.throws(() => latencyBudgetMs({ PERF_BUDGETS_LATENCY_MS: bad }), /PERF_BUDGETS_LATENCY_MS/);
    }
});
