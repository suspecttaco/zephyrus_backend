import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { assertLocalDatabaseHost, prunableDatabases } from "../tests/support/test-database-name.js";
import { resolveTestDatabase } from "../tests/integration/postgres-test-support.js";
import { listIntegrationFiles } from "./test-integration.js";

export interface PruneClient {
    query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

export interface PruneReport {
    candidates: string[];
    dropped: string[];
    skipped: string[];
}

// Solo borra bases del conjunto derivado de los archivos de prueba, sin FORCE: una base con sesiones abiertas se omite.
export async function prune(
    client: PruneClient,
    files: readonly string[],
    apply: boolean,
    log: (line: string) => void = console.log,
): Promise<PruneReport> {
    const rows = await client.query("SELECT datname FROM pg_database");
    const candidates = prunableDatabases(
        rows.map((row) => String(row.datname)),
        files,
    );
    const report: PruneReport = { candidates, dropped: [], skipped: [] };
    for (const name of candidates) {
        if (!apply) {
            log(`se borraria ${name}`);
            continue;
        }
        const sessions = await client.query("SELECT count(*)::int AS total FROM pg_stat_activity WHERE datname = $1", [
            name,
        ]);
        if (Number(sessions[0]?.total) > 0) {
            log(`se omite ${name}: tiene conexiones activas`);
            report.skipped.push(name);
            continue;
        }
        // El nombre salio de derivedDatabases: solo letras minusculas, digitos y guiones bajos.
        await client.query(`DROP DATABASE IF EXISTS "${name}"`);
        report.dropped.push(name);
    }
    log(
        apply
            ? `bases de prueba por archivo eliminadas: ${String(report.dropped.length)}, omitidas: ${String(report.skipped.length)}`
            : `simulacion: ${String(candidates.length)} bases serian eliminadas; repite con --yes para borrarlas`,
    );
    return report;
}

export async function main(argv: readonly string[], root = resolve(import.meta.dirname, "..")): Promise<number> {
    const apply = argv.includes("--yes") && !argv.includes("--dry-run");
    const target = resolveTestDatabase();
    assertLocalDatabaseHost(target.maintenanceUrl);
    const maintenance = new DataSource({ type: "postgres", url: target.maintenanceUrl, poolSize: 1 });
    await maintenance.initialize();
    try {
        await prune(maintenance, listIntegrationFiles(root), apply);
        return 0;
    } finally {
        await maintenance.destroy();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main(process.argv.slice(2));
}
