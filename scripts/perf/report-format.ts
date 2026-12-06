import os from "node:os";
import type { DataSource } from "typeorm";
import type { StatementReport } from "./explain-engine.js";

export interface ReportMeta {
    label: string;
    profile: string;
    postgres: string;
    node: string;
    cpu: string;
    memoryGb: number;
    rows: Record<string, number>;
}

export async function collectMeta(dataSource: DataSource, label: string, profile: string): Promise<ReportMeta> {
    const [{ version }] = await dataSource.query<{ version: string }[]>("SELECT version()");
    const rows: Record<string, number> = {};
    for (const table of ["gastos", "participaciones_gasto", "liquidaciones", "users", "grupos_hogar"]) {
        const [{ n }] = await dataSource.query<{ n: string }[]>(`SELECT count(*) AS n FROM ${table}`);
        rows[table] = Number(n);
    }
    return {
        label,
        profile,
        postgres: version.split(" on ")[0],
        node: process.version,
        cpu: `${os.cpus()[0].model.trim()} x${String(os.cpus().length)}`,
        memoryGb: Math.round(os.totalmem() / 1024 ** 3),
        rows,
    };
}

const fixed = (value: number): string => value.toFixed(2);

function header(meta: ReportMeta): string[] {
    return [
        `label: ${meta.label}`,
        `profile: ${meta.profile} (${Object.entries(meta.rows)
            .map(([table, count]) => `${table} ${String(count)}`)
            .join(", ")})`,
        `postgres: ${meta.postgres}; node: ${meta.node}; cpu: ${meta.cpu}; memory: ${String(meta.memoryGb)} GB`,
        "planner: defaults (no enable_seqscan override); 1 warm-up run and 5 measured runs per statement, median reported",
    ];
}

export function renderText(meta: ReportMeta, reports: readonly StatementReport[]): string {
    const lines = ["EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON) report", ...header(meta), ""];
    for (const report of reports) {
        lines.push(
            `== ${report.entry} [${report.kind}]`,
            `execution ${fixed(report.executionMs)} ms; planning ${fixed(report.planningMs)} ms; shared hit ${String(report.sharedHit)}, read ${String(report.sharedRead)}; sort input rows ${String(report.sortRows)}`,
            `seq scans: ${report.seqScans.join(", ") || "none"}; indexes: ${report.indexes.join(", ") || "none"}`,
            ...report.nodes.map((node) => `  ${node}`),
            "",
        );
    }
    return `${lines.join("\n")}\n`;
}

export function renderMarkdown(meta: ReportMeta, reports: readonly StatementReport[]): string {
    const lines = [
        `# Plan report: ${meta.label}`,
        "",
        ...header(meta).map((line) => `- ${line}`),
        "",
        "| Query | Kind | Execution ms | Buffers (hit+read) | Access | Sort rows | Seq scans |",
        "| --- | --- | ---: | ---: | --- | ---: | --- |",
        ...reports.map(
            (report) =>
                `| ${report.entry} | ${report.kind} | ${fixed(report.executionMs)} | ${String(report.sharedHit + report.sharedRead)} | ${report.indexes.join(", ") || "-"} | ${String(report.sortRows)} | ${report.seqScans.join(", ") || "-"} |`,
        ),
        "",
    ];
    return lines.join("\n");
}
