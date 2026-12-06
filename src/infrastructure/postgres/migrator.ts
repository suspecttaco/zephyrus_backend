import { MigrationExecutor, type DataSource, type QueryRunner } from "typeorm";

export const MIGRATION_LOCK_KEY = 727001;

const LOCK_RETRY_MS = 250;
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;

export class SchemaNotReadyError extends Error {
    constructor() {
        super("database schema is not up to date; run the migrate command (npm run db:migrate)");
        this.name = "SchemaNotReadyError";
    }
}

export class MigrationLockTimeoutError extends Error {
    constructor() {
        super("another migration process is holding the lock");
        this.name = "MigrationLockTimeoutError";
    }
}

export interface MigratorOptions {
    lockTimeoutMs?: number;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(holder: QueryRunner, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const rows = (await holder.query("SELECT pg_try_advisory_lock($1) AS locked", [MIGRATION_LOCK_KEY])) as {
            locked: boolean;
        }[];
        if (rows[0].locked) return;
        if (Date.now() >= deadline) throw new MigrationLockTimeoutError();
        await sleep(Math.min(LOCK_RETRY_MS, Math.max(deadline - Date.now(), 1)));
    }
}

// El candado vive en una conexión aparte de la que migra: es de sesión y PostgreSQL lo libera si el proceso muere.
async function withMigrationLock<T>(
    dataSource: DataSource,
    options: MigratorOptions,
    work: () => Promise<T>,
): Promise<T> {
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    try {
        await acquireLock(holder, options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
        return await work();
    } finally {
        try {
            await holder.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
        } catch {
            // Si falla, cerrar la sesión libera el candado de todos modos.
        }
        await holder.release();
    }
}

export function migrateToLatest(dataSource: DataSource, options: MigratorOptions = {}): Promise<string[]> {
    return withMigrationLock(dataSource, options, async () => {
        const applied = await dataSource.runMigrations();
        return applied.map((migration) => migration.name);
    });
}

export function revertLastMigration(dataSource: DataSource, options: MigratorOptions = {}): Promise<string | null> {
    return withMigrationLock(dataSource, options, async () => {
        const executed = await new MigrationExecutor(dataSource).getExecutedMigrations();
        if (executed.length === 0) return null;
        await dataSource.undoLastMigration();
        return executed[0].name;
    });
}

export async function listMigrations(dataSource: DataSource): Promise<{ name: string; applied: boolean }[]> {
    const executed = await new MigrationExecutor(dataSource).getExecutedMigrations();
    const applied = new Set(executed.map((migration) => migration.name));
    return dataSource.migrations.map((migration) => {
        const name = migration.name ?? migration.constructor.name;
        return { name, applied: applied.has(name) };
    });
}

export async function assertSchemaUpToDate(dataSource: DataSource): Promise<void> {
    const pending = await new MigrationExecutor(dataSource).getPendingMigrations();
    if (pending.length > 0) throw new SchemaNotReadyError();
}
