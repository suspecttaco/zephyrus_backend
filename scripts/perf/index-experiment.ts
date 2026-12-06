import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DataSource } from "typeorm";
import {
    createStatementRecorder,
    openPerfDataSource,
    perfDatabaseUrl,
    resolvePerfDatabase,
    withMaintenance,
    type PerfDatabaseTarget,
} from "./database.js";
import { runCatalog, type StatementReport } from "./explain-engine.js";
import { median } from "./plan-summary.js";
import { buildCatalog } from "./query-catalog.js";
import { loadFixtures } from "./synthetic-data.js";

export const ADOPTION = {
    baselineMs: 25,
    baselineSortRows: 10_000,
    baselineBlocks: 5_000,
    minReduction: 0.4,
    maxInsertCost: 0.25,
} as const;

export interface Candidate {
    id: "C1" | "C2" | "C3" | "C4";
    index: string;
    table: "gastos" | "liquidaciones";
    createSql: string;
    families: readonly string[];
}

export const CANDIDATES: readonly Candidate[] = [
    {
        id: "C1",
        index: "ix_gastos_grupo_activos_fecha",
        table: "gastos",
        createSql: `CREATE INDEX "ix_gastos_grupo_activos_fecha" ON "gastos" ("grupo_id", "fecha" DESC, "seq" DESC) WHERE "eliminado_en" IS NULL`,
        families: ["Q1-expenses-default"],
    },
    {
        id: "C2",
        index: "ix_gastos_grupo_categoria_activos_fecha",
        table: "gastos",
        createSql: `CREATE INDEX "ix_gastos_grupo_categoria_activos_fecha" ON "gastos" ("grupo_id", "categoria_id", "fecha" DESC, "seq" DESC) WHERE "eliminado_en" IS NULL`,
        families: ["Q3-expenses-category"],
    },
    {
        id: "C3",
        index: "ix_liquidaciones_grupo_estado_activos",
        table: "liquidaciones",
        createSql: `CREATE INDEX "ix_liquidaciones_grupo_estado_activos" ON "liquidaciones" ("grupo_id", "estado", "creado_en", "seq") WHERE "eliminado_en" IS NULL`,
        families: ["Q7-settlements"],
    },
    {
        id: "C4",
        index: "ix_liquidaciones_grupo_activos_creado",
        table: "liquidaciones",
        createSql: `CREATE INDEX "ix_liquidaciones_grupo_activos_creado" ON "liquidaciones" ("grupo_id", "creado_en", "seq") WHERE "eliminado_en" IS NULL`,
        families: ["Q6-settlements-default", "Q7-settlements"],
    },
];

export interface EntryComparison {
    entry: string;
    beforeMs: number;
    afterMs: number;
    beforeSortRows: number;
    afterSortRows: number;
    beforeBlocks: number;
    afterBlocks: number;
    usesIndex: boolean;
}

export interface Decision {
    candidate: Candidate;
    comparison: EntryComparison | undefined;
    baselineQualifies: boolean;
    reduction: number;
    sortEliminated: boolean;
    insertCost: number;
    adopted: boolean;
    count: EntryComparison | undefined;
}

export function decide(
    candidate: Candidate,
    comparisons: readonly EntryComparison[],
    insertCost: number,
    countComparisons: readonly EntryComparison[] = [],
): Decision {
    const worst = [...comparisons].sort((a, b) => b.beforeMs - a.beforeMs)[0] as EntryComparison | undefined;
    const baselineQualifies =
        worst !== undefined &&
        (worst.beforeMs > ADOPTION.baselineMs ||
            worst.beforeSortRows > ADOPTION.baselineSortRows ||
            worst.beforeBlocks > ADOPTION.baselineBlocks);
    const reduction = worst && worst.beforeMs > 0 ? (worst.beforeMs - worst.afterMs) / worst.beforeMs : 0;
    const sortEliminated =
        worst !== undefined && worst.beforeSortRows > ADOPTION.baselineSortRows && worst.afterSortRows === 0;
    const adopted =
        worst !== undefined &&
        baselineQualifies &&
        worst.usesIndex &&
        (reduction >= ADOPTION.minReduction || sortEliminated) &&
        insertCost <= ADOPTION.maxInsertCost;
    const count = [...countComparisons].sort((a, b) => b.beforeMs - a.beforeMs)[0] as EntryComparison | undefined;
    return { candidate, comparison: worst, baselineQualifies, reduction, sortEliminated, insertCost, adopted, count };
}

function familyReports(
    reports: readonly StatementReport[],
    families: readonly string[],
    kind: StatementReport["kind"],
): StatementReport[] {
    return reports.filter(
        (report) =>
            report.kind === kind && report.entry.includes("-hot-") && families.some((f) => report.entry.startsWith(f)),
    );
}

async function measureInsert(dataSource: DataSource, table: Candidate["table"]): Promise<number> {
    const sql =
        table === "gastos"
            ? `INSERT INTO gastos (id, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en)
               SELECT overlay(overlay(md5('exp:' || n) placing '4' from 13) placing '8' from 17)::uuid, g.id, 1000000 + n, u.id, 'c0000000-0000-4000-8000-000000000001', 'insercion', 100 + n,
                      timestamptz '2025-01-01' + n * interval '1 minute', now(), now()
               FROM generate_series(1, 20000) n, grupos_hogar g, users u WHERE g.seq = 3 AND u.seq = 21`
            : `INSERT INTO liquidaciones (id, grupo_id, de_usuario_id, para_usuario_id, monto_centavos, estado, creado_en, actualizado_en)
               SELECT overlay(overlay(md5('exp:' || n) placing '4' from 13) placing '8' from 17)::uuid, g.id, a.id, b.id, 100 + n, 'NOTIFIED',
                      timestamptz '2025-01-01' + n * interval '1 minute', now()
               FROM generate_series(1, 20000) n, grupos_hogar g, users a, users b WHERE g.seq = 3 AND a.seq = 21 AND b.seq = 22`;
    const runs: number[] = [];
    for (let run = 0; run < 3; run += 1) {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const started = performance.now();
            await runner.query(sql);
            runs.push(performance.now() - started);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
        await dataSource.query(`VACUUM ${table}`);
    }
    return median(runs);
}

function compare(before: StatementReport[], after: StatementReport[], index: string): EntryComparison[] {
    return before.flatMap((report) => {
        const match = after.find((candidate) => candidate.entry === report.entry);
        if (!match) return [];
        return [
            {
                entry: report.entry,
                beforeMs: report.executionMs,
                afterMs: match.executionMs,
                beforeSortRows: report.sortRows,
                afterSortRows: match.sortRows,
                beforeBlocks: report.sharedHit + report.sharedRead,
                afterBlocks: match.sharedHit + match.sharedRead,
                usesIndex: match.indexes.includes(index),
            },
        ];
    });
}

async function createExperimentDatabase(base: PerfDatabaseTarget, experiment: string): Promise<void> {
    await withMaintenance(base, async (maintenance) => {
        await maintenance.query(`DROP DATABASE IF EXISTS "${experiment}" WITH (FORCE)`);
        await maintenance.query(`CREATE DATABASE "${experiment}" TEMPLATE "${base.database}"`);
    });
}

async function dropExperimentDatabase(base: PerfDatabaseTarget, experiment: string): Promise<void> {
    await withMaintenance(base, async (maintenance) => {
        await maintenance.query(`DROP DATABASE IF EXISTS "${experiment}" WITH (FORCE)`);
    });
}

function renderDecision(decisions: readonly Decision[], baseInsert: Record<string, number>, profile: string): string {
    const pct = (value: number): string => `${(value * 100).toFixed(0)} %`;
    const lines = [
        "# Index decision",
        "",
        `Profile: ${profile}. Each candidate is created alone in a copy of the performance database, followed by VACUUM ANALYZE.`,
        `Adoption rule: baseline above ${String(ADOPTION.baselineMs)} ms, or a Sort over ${String(ADOPTION.baselineSortRows)} rows, or over ${String(ADOPTION.baselineBlocks)} buffers; and the candidate cuts the median by ${pct(ADOPTION.minReduction)} or removes the Sort and is used by the plan; and a 20 000-row insert costs at most ${pct(ADOPTION.maxInsertCost)} more (median of 3).`,
        "",
        "| Candidate | Index | Worst entry in its family | Median before ms | Median after ms | Reduction | Sort rows before / after | Buffers before / after | Insert cost | Adopted | Count query ms before / after (informational) |",
        "| --- | --- | --- | ---: | ---: | ---: | --- | --- | ---: | --- | --- |",
        ...decisions.map((decision) => {
            const c = decision.comparison;
            return `| ${decision.candidate.id} | ${decision.candidate.index} | ${c?.entry ?? "-"} | ${c?.beforeMs.toFixed(2) ?? "-"} | ${c?.afterMs.toFixed(2) ?? "-"} | ${pct(decision.reduction)} | ${String(c?.beforeSortRows ?? 0)} / ${String(c?.afterSortRows ?? 0)} | ${String(c?.beforeBlocks ?? 0)} / ${String(c?.afterBlocks ?? 0)} | ${pct(decision.insertCost)} | ${decision.adopted ? "yes" : "no"} | ${decision.count ? `${decision.count.beforeMs.toFixed(2)} / ${decision.count.afterMs.toFixed(2)} (${decision.count.entry})` : "-"} |`;
        }),
        "",
        `Insert baseline (20 000 rows, median of 3): gastos ${baseInsert.gastos.toFixed(0)} ms, liquidaciones ${baseInsert.liquidaciones.toFixed(0)} ms.`,
        "",
    ];
    return lines.join("\n");
}

async function main(): Promise<void> {
    const base = resolvePerfDatabase(process.env);
    const experiment = `${base.database.replace(/_(perf|test)$/, "")}_exp_perf`;
    await createExperimentDatabase(base, experiment);
    const url = perfDatabaseUrl(base, experiment);
    const recorder = createStatementRecorder();
    const dataSource = await openPerfDataSource({ url, recorder });
    try {
        const fixtures = await loadFixtures(dataSource, "standard");
        const entries = buildCatalog(fixtures);
        const families = CANDIDATES.flatMap((candidate) => candidate.families);
        const filter = (entry: { name: string }): boolean =>
            entry.name.includes("-hot-") && families.some((family) => entry.name.startsWith(family));
        const baseline = await runCatalog({ dataSource, recorder }, fixtures, { catalog: entries, filter });
        const baseInsert = {
            gastos: await measureInsert(dataSource, "gastos"),
            liquidaciones: await measureInsert(dataSource, "liquidaciones"),
        };
        const decisions: Decision[] = [];
        for (const candidate of CANDIDATES) {
            await dataSource.query(candidate.createSql);
            await dataSource.query(`VACUUM (ANALYZE) ${candidate.table}`);
            const after = await runCatalog({ dataSource, recorder }, fixtures, {
                catalog: entries,
                filter: (entry) => candidate.families.some((family) => entry.name.startsWith(family)) && filter(entry),
            });
            const withIndex = await measureInsert(dataSource, candidate.table);
            await dataSource.query(`DROP INDEX "${candidate.index}"`);
            await dataSource.query(`VACUUM (ANALYZE) ${candidate.table}`);
            const insertCost = (withIndex - baseInsert[candidate.table]) / baseInsert[candidate.table];
            decisions.push(
                decide(
                    candidate,
                    compare(
                        familyReports(baseline, candidate.families, "data"),
                        familyReports(after, candidate.families, "data"),
                        candidate.index,
                    ),
                    insertCost,
                    compare(
                        familyReports(baseline, candidate.families, "count"),
                        familyReports(after, candidate.families, "count"),
                        candidate.index,
                    ),
                ),
            );
        }
        const out = path.join("perf", "reports", "index-decision.md");
        await mkdir(path.dirname(out), { recursive: true });
        await writeFile(out, renderDecision(decisions, baseInsert, "standard"));
        for (const decision of decisions) {
            console.log(
                `${decision.candidate.id} ${decision.candidate.index}: ${decision.adopted ? "adopted" : "discarded"}`,
            );
        }
    } finally {
        await dataSource.destroy();
        await dropExperimentDatabase(base, experiment);
    }
}

if (process.argv[1]?.endsWith("index-experiment.ts")) {
    main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
