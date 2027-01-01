import { DataSource } from "typeorm";
import {
    buildDataSourceOptions,
    type PostgresDataSourceOptions,
} from "../../src/infrastructure/postgres/data-source.js";
import { EXPRESSION_INDEXES } from "../../src/infrastructure/postgres/expression-indexes.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrateToLatest } from "../../src/infrastructure/postgres/migrator.js";
import { seedFixtures } from "../contracts/fixtures.js";
import type { ContractBackend } from "../contracts/repository-contract.js";

export const DEFAULT_TEST_DATABASE_URL = "postgres://postgres:postgrespassword@localhost:5432/backend_db_test";
const TEST_DATABASE_NAME = /^[a-z0-9_]+_test$/;
const PREFLIGHT_TIMEOUT_MS = 5000;
const MIGRATIONS_TABLE = "schema_migrations";

export function assertTestDatabaseName(name: string): string {
    if (!TEST_DATABASE_NAME.test(name)) {
        throw new Error("refusing to run: the test database name must match ^[a-z0-9_]+_test$");
    }
    return name;
}

export interface TestDatabaseTarget {
    url: string;
    database: string;
    referenceUrl: string;
    referenceDatabase: string;
    maintenanceUrl: string;
    hostPort: string;
}

export function resolveTestDatabase(env: NodeJS.ProcessEnv = process.env): TestDatabaseTarget {
    const url = env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
    const parsed = new URL(url);
    const database = assertTestDatabaseName(decodeURIComponent(parsed.pathname.slice(1)));
    const referenceDatabase = assertTestDatabaseName(`${database.slice(0, -"_test".length)}_ref_test`);
    const reference = new URL(url);
    reference.pathname = `/${referenceDatabase}`;
    const maintenance = new URL(url);
    maintenance.pathname = "/postgres";
    return {
        url,
        database,
        referenceUrl: reference.toString(),
        referenceDatabase,
        maintenanceUrl: maintenance.toString(),
        hostPort: parsed.host,
    };
}

async function ensureDatabase(target: TestDatabaseTarget, database: string): Promise<void> {
    const maintenance = new DataSource({
        type: "postgres",
        url: target.maintenanceUrl,
        connectTimeoutMS: PREFLIGHT_TIMEOUT_MS,
        poolSize: 1,
    });
    try {
        await maintenance.initialize();
    } catch {
        throw new Error(
            `PostgreSQL is not reachable at ${target.hostPort}; start it with: docker compose up -d --wait postgres (npm run db:up)`,
        );
    }
    try {
        const found = await maintenance.query<unknown[]>("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
        if (found.length === 0) {
            // Los identificadores no admiten parámetros; el nombre ya pasó por assertTestDatabaseName.
            await maintenance.query(`CREATE DATABASE "${database}"`);
        }
    } finally {
        await maintenance.destroy();
    }
}

function testConfig(url: string) {
    return {
        driver: "postgres",
        databaseUrl: url,
        poolMax: 5,
        connectTimeoutMs: PREFLIGHT_TIMEOUT_MS,
        applicationName: "zephyrus-api-test",
    } as const;
}

export interface TestDataSourceOverrides {
    migrations?: PostgresDataSourceOptions["migrations"];
    entities?: PostgresDataSourceOptions["entities"];
    dropSchema?: boolean;
    logging?: PostgresDataSourceOptions["logging"];
    logger?: PostgresDataSourceOptions["logger"];
}

export async function connectTestDataSource(overrides: TestDataSourceOverrides = {}): Promise<DataSource> {
    const target = resolveTestDatabase();
    await ensureDatabase(target, target.database);
    const dataSource = new DataSource({
        ...buildDataSourceOptions(testConfig(target.url)),
        ...overrides,
        dropSchema: overrides.dropSchema ?? false,
    });
    return dataSource.initialize();
}

export async function openTestDataSource(): Promise<DataSource> {
    const dataSource = await connectTestDataSource({ dropSchema: true });
    await migrateToLatest(dataSource);
    return dataSource;
}

// Único sitio con synchronize: la base de referencia es lo que piden los EntitySchema más los índices de expresión que
// un EntitySchema no puede declarar, para compararla con las migraciones.
export async function openReferenceDataSource(
    overrides: Pick<TestDataSourceOverrides, "entities"> = {},
): Promise<DataSource> {
    const target = resolveTestDatabase();
    await ensureDatabase(target, target.referenceDatabase);
    const dataSource = new DataSource({
        ...buildDataSourceOptions(testConfig(target.referenceUrl)),
        ...overrides,
        migrations: [],
        synchronize: true,
        dropSchema: true,
    });
    await dataSource.initialize();
    for (const index of EXPRESSION_INDEXES) await dataSource.query(index.createSql);
    return dataSource;
}

export interface SchemaPlan {
    upQueries: { query: string }[];
}

export function unexpectedChanges(plan: SchemaPlan): string[] {
    const declared = EXPRESSION_INDEXES.map((index) => `DROP INDEX "public"."${index.name}"`);
    return plan.upQueries.map((query) => query.query).filter((query) => !declared.includes(query));
}

export async function resetTables(dataSource: DataSource): Promise<void> {
    const tables = dataSource.entityMetadatas
        .filter((metadata) => metadata.tableName !== MIGRATIONS_TABLE)
        .map((metadata) => dataSource.driver.escape(metadata.tableName));
    await dataSource.query(`TRUNCATE TABLE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
}

export async function createPostgresBackend(dataSource: DataSource): Promise<ContractBackend> {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

// Los repositorios actuales escriben columnas de cuenta que un esquema anterior no tiene: se añaden solo para sembrar.
export async function withAccountColumns<T>(dataSource: DataSource, seed: () => Promise<T>): Promise<T> {
    await dataSource.query(
        `ALTER TABLE users ADD COLUMN email_verified_at timestamptz, ADD COLUMN credentials_changed_at timestamptz,
            ADD COLUMN deleted_at timestamptz, ADD COLUMN google_subject text, ADD COLUMN google_email text,
            ADD COLUMN google_linked_at timestamptz`,
    );
    try {
        return await seed();
    } finally {
        await dataSource.query(
            `ALTER TABLE users DROP COLUMN email_verified_at, DROP COLUMN credentials_changed_at, DROP COLUMN deleted_at,
                DROP COLUMN google_subject, DROP COLUMN google_email, DROP COLUMN google_linked_at`,
        );
    }
}

// Igual que las de cuenta: columnas de recordatorios que escriben los adaptadores actuales.
export async function withReminderColumns<T>(dataSource: DataSource, seed: () => Promise<T>): Promise<T> {
    await dataSource.query(
        `ALTER TABLE notificaciones ADD COLUMN fecha_vencimiento date, ADD COLUMN pago_recurrente_id uuid,
            ADD COLUMN deuda_personal_id uuid, ADD COLUMN novedad_id uuid`,
    );
    await dataSource.query(`ALTER TABLE deudas_hogar ADD COLUMN fecha_vencimiento date`);
    try {
        return await seed();
    } finally {
        await dataSource.query(
            `ALTER TABLE notificaciones DROP COLUMN fecha_vencimiento, DROP COLUMN pago_recurrente_id,
                DROP COLUMN deuda_personal_id, DROP COLUMN novedad_id`,
        );
        await dataSource.query(`ALTER TABLE deudas_hogar DROP COLUMN fecha_vencimiento`);
    }
}

// Igual que las anteriores: la columna de categoría propia que escriben los adaptadores actuales.
export async function withCategoryColumns<T>(dataSource: DataSource, seed: () => Promise<T>): Promise<T> {
    const added: string[] = [];
    for (const table of ["movements", "pagos_recurrentes", "gastos", "presupuestos"]) {
        const [{ pending }] = await dataSource.query<{ pending: boolean }[]>(
            `SELECT to_regclass($1) IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM information_schema.columns
                 WHERE table_name = $1 AND column_name = 'categoria_propia_id' AND table_schema = current_schema()
             ) AS pending`,
            [table],
        );
        if (!pending) continue;
        await dataSource.query(`ALTER TABLE ${table} ADD COLUMN categoria_propia_id uuid`);
        added.push(table);
    }
    try {
        return await seed();
    } finally {
        for (const table of added) await dataSource.query(`ALTER TABLE ${table} DROP COLUMN categoria_propia_id`);
    }
}
