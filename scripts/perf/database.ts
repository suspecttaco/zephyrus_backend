import { DataSource } from "typeorm";
import { buildDataSourceOptions } from "../../src/infrastructure/postgres/data-source.js";
import { migrateToLatest } from "../../src/infrastructure/postgres/migrator.js";

export const DEFAULT_PERF_DATABASE_URL = "postgres://postgres:postgrespassword@localhost:5432/backend_perf";
const PERF_DATABASE_NAME = /^[a-z0-9_]+_(perf|test)$/;
const CONNECT_TIMEOUT_MS = 5000;

export function assertPerfDatabaseName(name: string): string {
    if (!PERF_DATABASE_NAME.test(name)) {
        throw new Error("refusing to run: the database name must match ^[a-z0-9_]+_(perf|test)$");
    }
    return name;
}

export interface PerfDatabaseTarget {
    url: string;
    database: string;
    maintenanceUrl: string;
}

export function resolvePerfDatabase(env: NodeJS.ProcessEnv = process.env): PerfDatabaseTarget {
    const url = env.PERF_DATABASE_URL ?? DEFAULT_PERF_DATABASE_URL;
    const parsed = new URL(url);
    const database = assertPerfDatabaseName(decodeURIComponent(parsed.pathname.slice(1)));
    const maintenance = new URL(url);
    maintenance.pathname = "/postgres";
    return { url, database, maintenanceUrl: maintenance.toString() };
}

export function perfDatabaseUrl(base: PerfDatabaseTarget, database: string): string {
    const url = new URL(base.url);
    url.pathname = `/${assertPerfDatabaseName(database)}`;
    return url.toString();
}

export async function withMaintenance<T>(
    target: PerfDatabaseTarget,
    work: (maintenance: DataSource) => Promise<T>,
): Promise<T> {
    const maintenance = new DataSource({
        type: "postgres",
        url: target.maintenanceUrl,
        connectTimeoutMS: CONNECT_TIMEOUT_MS,
        poolSize: 1,
    });
    try {
        await maintenance.initialize();
    } catch {
        throw new Error("PostgreSQL is not reachable; start it (npm run db:up) or point PERF_DATABASE_URL elsewhere");
    }
    try {
        return await work(maintenance);
    } finally {
        await maintenance.destroy();
    }
}

export async function ensurePerfDatabase(target: PerfDatabaseTarget): Promise<void> {
    await withMaintenance(target, async (maintenance) => {
        const found = await maintenance.query<unknown[]>("SELECT 1 FROM pg_database WHERE datname = $1", [
            target.database,
        ]);
        // Los identificadores no admiten parámetros; el nombre ya pasó por assertPerfDatabaseName.
        if (found.length === 0) await maintenance.query(`CREATE DATABASE "${target.database}"`);
    });
}

export interface StatementLog {
    query: string;
    parameters: unknown[];
}

export interface StatementRecorder {
    logger: {
        logQuery(query: string, parameters?: unknown[]): void;
        logQueryError(): void;
        logQuerySlow(): void;
        logSchemaBuild(): void;
        logMigration(): void;
        log(): void;
    };
    record<T>(work: () => Promise<T>): Promise<{ result: T; statements: StatementLog[] }>;
}

function ignore(): void {
    return undefined;
}

export function createStatementRecorder(): StatementRecorder {
    let active: StatementLog[] | undefined;
    return {
        logger: {
            logQuery(query, parameters) {
                active?.push({ query, parameters: parameters ?? [] });
            },
            logQueryError: ignore,
            logQuerySlow: ignore,
            logSchemaBuild: ignore,
            logMigration: ignore,
            log: ignore,
        },
        async record(work) {
            const statements: StatementLog[] = [];
            active = statements;
            try {
                return { result: await work(), statements };
            } finally {
                active = undefined;
            }
        },
    };
}

export interface OpenPerfOptions {
    url?: string;
    migrate?: boolean;
    recorder?: StatementRecorder;
    poolMax?: number;
}

export async function openPerfDataSource(options: OpenPerfOptions = {}): Promise<DataSource> {
    const target = options.url
        ? resolvePerfDatabase({ PERF_DATABASE_URL: options.url })
        : resolvePerfDatabase(process.env);
    await ensurePerfDatabase(target);
    const dataSource = new DataSource({
        ...buildDataSourceOptions({
            driver: "postgres",
            databaseUrl: target.url,
            poolMax: options.poolMax ?? 5,
            connectTimeoutMs: CONNECT_TIMEOUT_MS,
            applicationName: "zephyrus-perf",
        }),
        ...(options.recorder ? { logging: ["query"] as ["query"], logger: options.recorder.logger } : {}),
    });
    await dataSource.initialize();
    if (options.migrate) await migrateToLatest(dataSource);
    return dataSource;
}
