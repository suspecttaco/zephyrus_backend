import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { explainStatement, explainWithRunner } from "../../scripts/perf/explain-engine.js";
import { buildCatalog } from "../../scripts/perf/query-catalog.js";
import { openSeededPerf, type SeededPerf } from "../support/perf-support.js";

const DATA_TABLES = ["gastos", "liquidaciones", "participaciones_gasto", "miembros_grupo"];

let perf: SeededPerf;

before(async () => {
    perf = await openSeededPerf("ci");
});

after(async () => {
    await perf.close();
});

void test("cada consulta del catálogo emite solo SELECT y al menos una sentencia", async () => {
    for (const entry of buildCatalog(perf.fixtures)) {
        const statements = await perf.backend.capture(entry);
        assert.ok(statements.length > 0, `${entry.name} emitted nothing`);
        for (const statement of statements) {
            assert.match(statement.query, /^\s*SELECT\b/i, entry.name);
        }
    }
});

void test("el plan por defecto no recorre las tablas de datos y usa un índice esperado", async () => {
    const checked = buildCatalog(perf.fixtures).filter((entry) => entry.automated && entry.planChecked);
    assert.ok(checked.length >= 30, `only ${String(checked.length)} checked entries`);
    for (const entry of checked) {
        for (const statement of await perf.backend.capture(entry)) {
            const plan = await explainStatement(perf.observedSource, statement);
            const label = `${entry.name} [${statement.kind}]`;
            assert.equal(
                plan.hasSeqScanOn(DATA_TABLES),
                false,
                `${label} scans a data table:\n${plan.nodes.map((n) => n.type).join(" > ")}`,
            );
            assert.equal(
                plan.usesAnyIndex(entry.expectedIndexes),
                true,
                `${label} uses none of ${entry.expectedIndexes.join(", ")}`,
            );
        }
    }
});

void test("la página se resuelve en la base: el nodo Limit consume como mucho desplazamiento más límite", async () => {
    const paged = buildCatalog(perf.fixtures).filter((entry) => entry.window !== undefined && entry.planChecked);
    for (const entry of paged) {
        for (const statement of (await perf.backend.capture(entry)).filter((s) => s.kind === "data")) {
            const plan = await explainStatement(perf.observedSource, statement);
            const consumed = plan.limitInputRows();
            assert.notEqual(consumed, undefined, `${entry.name} has no Limit node`);
            assert.ok((consumed ?? 0) <= (entry.window ?? 0), `${entry.name} consumed ${String(consumed)} rows`);
        }
    }
});

void test("las consultas exentas del plan documentan por qué", () => {
    const exempt = buildCatalog(perf.fixtures).filter((entry) => !entry.planChecked);
    assert.ok(exempt.length > 0);
    for (const entry of exempt) assert.ok((entry.note ?? "").length > 20, `${entry.name} needs a note`);
});

void test("sin el índice esperado el plan de la consulta de gastos deja de cumplirlo", async () => {
    const entry = buildCatalog(perf.fixtures).find((candidate) => candidate.name === "Q1-expenses-default-avg-p1");
    assert.ok(entry);
    const statements = await perf.backend.capture(entry);
    const runner = perf.observedSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
        await runner.query('DROP INDEX "ix_gastos_grupo_fecha"');
        await runner.query('DROP INDEX "ix_gastos_reporte"');
        await runner.query('DROP INDEX "ux_gastos_grupo_folio"');
        const plan = await explainWithRunner(runner, statements[0], { analyze: false });
        assert.equal(plan.usesAnyIndex(entry.expectedIndexes), false);
    } finally {
        await runner.rollbackTransaction();
        await runner.release();
    }
});

void test("R14: el resumen del hogar usa un indice parcial de la proyeccion y no recorre proy_gastos ni proy_liquidaciones con datos sembrados", async () => {
    const { dataSource, observedSource, recorder, backend } = perf;
    await dataSource.query(`
        INSERT INTO proy_gastos
        SELECT gen_random_uuid(),
               ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
               ('00000000-0000-4000-9000-' || lpad((n % 7)::text, 12, '0'))::uuid,
               ('00000000-0000-4000-a000-' || lpad((n % 5)::text, 12, '0'))::uuid,
               100 + (n % 900), timestamptz '2026-01-01' + (n || ' hours')::interval, n % 11 = 0, n + 1
        FROM generate_series(1, 300) AS g CROSS JOIN generate_series(1, 120) AS n
    `);
    await dataSource.query(`
        INSERT INTO proy_liquidaciones
        SELECT gen_random_uuid(),
               ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
               ('00000000-0000-4000-a000-000000000001')::uuid, ('00000000-0000-4000-a000-000000000002')::uuid, 50 + n,
               (ARRAY['CALCULATED_PENDING','NOTIFIED','PAID_UNDER_REVIEW','VERIFIED_SETTLED','CANCELLED'])[1 + n % 5],
               n % 13 = 0, n + 1
        FROM generate_series(1, 300) AS g CROSS JOIN generate_series(1, 40) AS n
    `);
    await dataSource.query(`ANALYZE proy_gastos`);
    await dataSource.query(`ANALYZE proy_liquidaciones`);

    const groupId = "00000000-0000-4000-8000-000000000042";
    const filters = [{}, { from: new Date("2026-01-03T00:00:00Z"), to: new Date("2026-01-04T00:00:00Z") }];
    for (const filter of filters) {
        const { statements } = await recorder.record(() =>
            backend.repos.householdProjectionRepository.summarize(groupId, filter),
        );
        const selects = statements.filter((statement) => /^\s*SELECT\b/i.test(statement.query));
        assert.equal(selects.length, 2, "una sentencia por tabla de origen");
        for (const statement of selects) {
            const plan = await explainStatement(observedSource, statement);
            const table = /FROM "(proy_[a-z_]+)"/.exec(statement.query)?.[1] ?? "";
            assert.equal(
                plan.hasSeqScanOn(["proy_gastos", "proy_liquidaciones"]),
                false,
                `${table} ${JSON.stringify(filter)}:\n${plan.nodes.map((n) => n.type).join(" > ")}`,
            );
            assert.equal(
                plan.usesAnyIndex(
                    table === "proy_gastos"
                        ? [
                              "ix_proy_gastos_grupo_categoria",
                              "ix_proy_gastos_grupo_pagador",
                              "ix_proy_gastos_grupo_fecha",
                          ]
                        : ["ix_proy_liquidaciones_grupo_estado"],
                ),
                true,
                `${table} sin indice de hogar`,
            );
        }
    }
});
