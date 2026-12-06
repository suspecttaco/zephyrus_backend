import type { DataSource, QueryRunner } from "typeorm";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import type { StatementLog, StatementRecorder } from "./database.js";
import { formatNodes, median, summarizePlan, type PlanSummary } from "./plan-summary.js";
import { buildCatalog, type CatalogEntry, type PostgresRepositories } from "./query-catalog.js";
import type { PerfFixtures } from "./synthetic-data.js";

export type StatementKind = "data" | "count";

export interface CapturedStatement extends StatementLog {
    kind: StatementKind;
}

export function classifyStatement(query: string): StatementKind {
    return /^\s*SELECT\s+COUNT\(/i.test(query) ? "count" : "data";
}

export interface ObservedBackend {
    repos: PostgresRepositories;
    capture(entry: CatalogEntry): Promise<CapturedStatement[]>;
}

export function observe(dataSource: DataSource, recorder: StatementRecorder): ObservedBackend {
    const repos = createPostgresRepositories(dataSource);
    return {
        repos,
        async capture(entry) {
            const { statements } = await recorder.record(() => entry.run(repos));
            return statements.map((statement) => ({ ...statement, kind: classifyStatement(statement.query) }));
        },
    };
}

export async function explainWithRunner(
    runner: QueryRunner,
    statement: StatementLog,
    options: { analyze?: boolean } = {},
): Promise<PlanSummary> {
    const flags = options.analyze === false ? "FORMAT JSON" : "ANALYZE, BUFFERS, VERBOSE, FORMAT JSON";
    const rows = (await runner.query(`EXPLAIN (${flags}) ${statement.query}`, statement.parameters)) as {
        "QUERY PLAN": unknown;
    }[];
    return summarizePlan(rows[0]["QUERY PLAN"]);
}

export async function explainStatement(dataSource: DataSource, statement: StatementLog): Promise<PlanSummary> {
    if (!/^\s*SELECT\b/i.test(statement.query)) throw new Error("only SELECT statements can be explained");
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    // EXPLAIN ANALYZE ejecuta la sentencia: la transacción que se revierte deja claro que nada se escribe.
    await runner.startTransaction();
    try {
        return await explainWithRunner(runner, statement);
    } finally {
        await runner.rollbackTransaction();
        await runner.release();
    }
}

export const WARMUP_RUNS = 1;
export const MEASURED_RUNS = 5;

export interface StatementReport {
    entry: string;
    family: string;
    kind: StatementKind;
    sql: string;
    executionMs: number;
    planningMs: number;
    sharedHit: number;
    sharedRead: number;
    sortRows: number;
    seqScans: string[];
    indexes: string[];
    nodes: string[];
    plan: PlanSummary;
}

export async function measureStatement(
    dataSource: DataSource,
    entry: CatalogEntry,
    statement: CapturedStatement,
): Promise<StatementReport> {
    for (let warm = 0; warm < WARMUP_RUNS; warm += 1) await explainStatement(dataSource, statement);
    const plans: PlanSummary[] = [];
    for (let run = 0; run < MEASURED_RUNS; run += 1) plans.push(await explainStatement(dataSource, statement));
    const medianMs = median(plans.map((plan) => plan.executionMs));
    const plan = plans.find((candidate) => candidate.executionMs === medianMs) ?? plans[0];
    return {
        entry: entry.name,
        family: entry.family,
        kind: statement.kind,
        sql: statement.query.replace(/\s+/g, " ").trim(),
        executionMs: medianMs,
        planningMs: median(plans.map((candidate) => candidate.planningMs)),
        sharedHit: plan.sharedHit,
        sharedRead: plan.sharedRead,
        sortRows: plan.sortInputRows(),
        seqScans: plan.nodes.filter((node) => node.type.includes("Seq Scan")).map((node) => node.relation ?? "?"),
        indexes: [...new Set(plan.nodes.flatMap((node) => (node.index ? [node.index] : [])))],
        nodes: formatNodes(plan),
        plan,
    };
}

export async function runCatalog(
    observed: { dataSource: DataSource; recorder: StatementRecorder },
    fixtures: PerfFixtures,
    options: { filter?: (entry: CatalogEntry) => boolean; catalog?: CatalogEntry[] } = {},
): Promise<StatementReport[]> {
    const backend = observe(observed.dataSource, observed.recorder);
    const catalog = (options.catalog ?? buildCatalog(fixtures)).filter(options.filter ?? (() => true));
    const reports: StatementReport[] = [];
    for (const entry of catalog) {
        for (const statement of await backend.capture(entry)) {
            reports.push(await measureStatement(observed.dataSource, entry, statement));
        }
    }
    return reports;
}
