import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { EntitySchema, type DataSource, type MigrationInterface, type QueryRunner } from "typeorm";
import { ALL_AUDIT_ACTIONS, ALL_AUDIT_ENTITIES } from "../../src/domain/security-audit-types.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { BASE_CATALOG_CREATED_AT, BASE_EXPENSE_CATEGORIES } from "../../src/domain/expense-category-catalog.js";
import { entitySchemas } from "../../src/infrastructure/postgres/data-source.js";
import { EXPRESSION_INDEXES } from "../../src/infrastructure/postgres/expression-indexes.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import {
    MIGRATION_LOCK_KEY,
    MigrationLockTimeoutError,
    SchemaNotReadyError,
    assertSchemaUpToDate,
    migrateToLatest,
    revertLastMigration,
} from "../../src/infrastructure/postgres/migrator.js";
import {
    connectTestDataSource,
    openReferenceDataSource,
    unexpectedChanges,
    type TestDataSourceOverrides,
    withAccountColumns,
    withCategoryColumns,
    withReminderColumns,
} from "./postgres-test-support.js";
import { schemaSnapshot } from "./schema-snapshot.js";
import { HouseholdDebtCollection } from "../../src/domain/entities/household-debt-collection.js";
import { Notification } from "../../src/domain/entities/notification.js";
import { NotificationType } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import {
    DEMO_GROUP_ID,
    DEMO_USER_ID,
    FIXTURE_CATEGORY_ID,
    OTHER_USER_ID,
    seedFixtures,
} from "../contracts/fixtures.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { DomainAggregate, DomainEventType } from "../../src/domain/domain-event-types.js";
import { DomainEvent } from "../../src/domain/entities/domain-event.js";
import { RefreshSession } from "../../src/domain/entities/refresh-session.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { makeSecurityEntry } from "../support/security-audit.js";
import { AccountType, MovementCategory, MovementType, RecurringFrequency } from "../../src/domain/enums.js";
import { ShoppingList } from "../../src/domain/entities/shopping-list.js";
import { seedDebtWorld } from "../contracts/household-debt-repository-contract.js";

const ALL_NAMES = [
    "CreateUsers1793786400000",
    "AddUserRole1793786460000",
    "CreateFinanceCore1793786520000",
    "UseHouseholdRoles1793786580000",
    "CreateHouseholdGroups1793786640000",
    "CreateExpenseCatalog1793786700000",
    "CreateExpensesAndSettlements1793786760000",
    "CreateBudgets1793786820000",
    "CreateCrossBalances1793786880000",
    "CreateSettlementHistory1793786940000",
    "CreateNotifications1793787000000",
    "CreateDomainEvents1793787060000",
    "CreateAuditLogs1793787120000",
    "CreateHouseholdProjection1793787180000",
    "AddSecurityAuditToAuditLogs1793787240000",
    "AddReportIndexes1793787300000",
    "AddExpenseFolio1793787360000",
    "CreateLoans1793787420000",
    "CreateInvestments1793787480000",
    "CreateShoppingLists1793787540000",
    "CardCutoffNotifications1793787600000",
    "MovementsAccountDateIndexes1793787660000",
    "CardPaymentDueDays1793787720000",
    "InstallmentsAutoCharge1793787780000",
    "InstallmentPartialCredit1793787840000",
    "CreateContacts1793787900000",
    "CreatePersonalDebts1793787960000",
    "CreateHouseholdDebts1793788080000",
    "AddExpenseShoppingList1793788140000",
    "RecurringPayments1793788200000",
    "SessionRefresh1793788260000",
    "UserPreferences1793788320000",
    "CreateExpenseRequests1793788380000",
    "AccountRecovery1793788440000",
    "AccountChangeCode1793788500000",
    "AccountDeletion1793788560000",
    "SpanishMovementDescriptions1793788620000",
    "InstallmentsCycleStart1793788680000",
    "InstallmentPostingDate1793788740000",
    "GoogleSignIn1793788800000",
    "SystemAdminRole1793788860000",
    "CreateUserFeedback1793788920000",
    "AccountSupport1793788980000",
    "CreateHouseholdInvitations1793789040000",
    "PaymentReminders1793789100000",
    "EditableCategories1793789160000",
    "InstallmentPurchaseEdit1793789220000",
    "CreateReleaseNotes1793789280000",
    "LoadReleaseNotesHistory1793789340000",
    "ReleaseNoteNotifications1793789400000",
];
const DOMAIN_TABLES = [
    "abonos_prestamo",
    "accounts",
    "aportes_inversion",
    "audit_logs",
    "categorias_gasto",
    "categorias_propias",
    "cobros_deuda_hogar",
    "cobros_deuda_personal",
    "comentarios_usuario",
    "contactos",
    "deudas_hogar",
    "deudas_personales",
    "eventos_dominio",
    "gastos",
    "grupos_hogar",
    "installment_purchases",
    "inversiones",
    "invitaciones_hogar",
    "items_lista_compras",
    "liquidacion_historial",
    "liquidaciones",
    "listas_compras",
    "miembros_grupo",
    "movements",
    "notificaciones",
    "novedades",
    "novedades_vistas",
    "pagos_recurrentes",
    "participaciones_gasto",
    "preferencias_usuario",
    "prestamos",
    "presupuestos",
    "proy_gastos",
    "proy_liquidaciones",
    "proyecciones_checkpoint",
    "rendimientos_inversion",
    "saldos_cruzados",
    "sesiones_refresco",
    "solicitudes_gasto",
    "solicitudes_soporte",
    "tokens_cuenta",
    "users",
];

const open: DataSource[] = [];

async function connect(overrides: TestDataSourceOverrides = {}): Promise<DataSource> {
    const dataSource = await connectTestDataSource(overrides);
    open.push(dataSource);
    return dataSource;
}

afterEach(async () => {
    for (const dataSource of open.splice(0)) {
        if (dataSource.isInitialized) await dataSource.destroy();
    }
});

async function tablesOf(dataSource: DataSource): Promise<string[]> {
    const rows = await dataSource.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return rows.map((row) => row.table_name);
}

async function recordedMigrations(dataSource: DataSource): Promise<string[]> {
    const rows = await dataSource.query<{ name: string }[]>(`SELECT name FROM schema_migrations ORDER BY id`);
    return rows.map((row) => row.name);
}

async function sequencesOf(dataSource: DataSource): Promise<string[]> {
    const rows = await dataSource.query<{ sequence_name: string }[]>(
        `SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public' ORDER BY sequence_name`,
    );
    return rows.map((row) => row.sequence_name);
}

async function migrated(): Promise<DataSource> {
    const dataSource = await connect({ dropSchema: true });
    await migrateToLatest(dataSource);
    return dataSource;
}

async function freshSnapshot() {
    const dataSource = await migrated();
    const snapshot = await schemaSnapshot(dataSource);
    await dataSource.destroy();
    return snapshot;
}

class Defective9999999999999 implements MigrationInterface {
    readonly name = "Defective9999999999999";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "defect_probe" ("id" integer)`);
        await queryRunner.query(`SELECT * FROM "table_that_does_not_exist"`);
    }

    async down(): Promise<void> {
        await Promise.resolve();
    }
}

void test("sobre una base vacía aplica todas las migraciones y registra una fila por cada una", async () => {
    const dataSource = await connect({ dropSchema: true });
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES);
    assert.deepEqual(await recordedMigrations(dataSource), ALL_NAMES);
    assert.deepEqual(await tablesOf(dataSource), [...DOMAIN_TABLES, "schema_migrations"].sort());
});

void test("aplicar de nuevo es un no-op con el mismo esquema y las mismas filas", async () => {
    const dataSource = await migrated();
    const before = await schemaSnapshot(dataSource);
    assert.deepEqual(await migrateToLatest(dataSource), []);
    assert.deepEqual(await schemaSnapshot(dataSource), before);
    assert.deepEqual(await recordedMigrations(dataSource), ALL_NAMES);
});

void test("desde un estado parcial aplica solo las pendientes", async () => {
    const first = await connect({ dropSchema: true, migrations: [migrations[0]] });
    assert.deepEqual(await migrateToLatest(first), [ALL_NAMES[0]]);
    await first.destroy();
    const all = await connect();
    assert.deepEqual(await migrateToLatest(all), ALL_NAMES.slice(1));
    assert.deepEqual(await recordedMigrations(all), ALL_NAMES);
});

void test("las filas preexistentes quedan con role = MEMBER tras migrar", async () => {
    const onlyUsers = await connect({ dropSchema: true, migrations: [migrations[0]] });
    await migrateToLatest(onlyUsers);
    await onlyUsers.query(
        `INSERT INTO users (id, email, password_hash, name, created_at)
         VALUES ('33333333-3333-4333-8333-333333333333', 'old@example.test', 'h', 'Old', now())`,
    );
    await onlyUsers.destroy();
    const all = await connect();
    await migrateToLatest(all);
    const rows = await all.query<{ role: string }[]>(`SELECT role FROM users`);
    assert.deepEqual(rows, [{ role: "MEMBER" }]);
});

void test("migrar convierte USER y ADMIN preexistentes en MEMBER y HOUSEHOLD_ADMIN y revertir los devuelve", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 3) });
    await migrateToLatest(previous);
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES
         ('44444444-4444-4444-8444-444444444441', 'user@example.test', 'h', 'U', 'USER', now()),
         ('44444444-4444-4444-8444-444444444442', 'admin@example.test', 'h', 'A', 'ADMIN', now())`,
    );
    await previous.destroy();
    const all = await connect({ migrations: migrations.slice(0, 4) });
    assert.deepEqual(await migrateToLatest(all), [ALL_NAMES[3]]);
    const roleOf = async (): Promise<string[]> =>
        (await all.query<{ role: string }[]>(`SELECT role FROM users ORDER BY email`)).map((row) => row.role);
    assert.deepEqual(await roleOf(), ["HOUSEHOLD_ADMIN", "MEMBER"]);
    await all.query(`UPDATE users SET role = 'READER' WHERE email = 'user@example.test'`);
    assert.equal(await revertLastMigration(all), ALL_NAMES[3]);
    assert.deepEqual(await roleOf(), ["ADMIN", "USER"]);
    const [defaults] = await all.query<{ column_default: string }[]>(
        `SELECT column_default FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'role'`,
    );
    assert.equal(defaults.column_default, "'USER'::text");
    await assert.rejects(all.query(`UPDATE users SET role = 'MEMBER' WHERE email = 'user@example.test'`));
});

void test("revertir deshace una migración por llamada en orden inverso y deja solo schema_migrations", async () => {
    const dataSource = await migrated();
    for (const name of [...ALL_NAMES].reverse().slice(0, ALL_NAMES.length - 2)) {
        assert.equal(await revertLastMigration(dataSource), name);
    }
    assert.deepEqual(await tablesOf(dataSource), ["schema_migrations", "users"]);
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[1]);
    const columns = await dataSource.query<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'users'`,
    );
    assert.ok(!columns.some((column) => column.column_name === "role"));
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[0]);
    assert.deepEqual(await tablesOf(dataSource), ["schema_migrations"]);
    assert.deepEqual(await sequencesOf(dataSource), ["schema_migrations_id_seq"]);
    const constraints = await dataSource.query<unknown[]>(
        `SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relnamespace = 'public'::regnamespace AND t.relname <> 'schema_migrations'`,
    );
    assert.deepEqual(constraints, []);
    assert.deepEqual(await recordedMigrations(dataSource), []);
    assert.equal(await revertLastMigration(dataSource), null);
});

void test("up, down y up de nuevo producen el mismo esquema que una base nueva", async () => {
    const expected = await freshSnapshot();
    const dataSource = await connect({ dropSchema: true });
    await migrateToLatest(dataSource);
    for (const _ of ALL_NAMES) await revertLastMigration(dataSource);
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
});

void test("un lote con una migración defectuosa no deja nada del lote ni sus filas", async () => {
    const defective = await connect({ dropSchema: true, migrations: [...migrations, Defective9999999999999] });
    await assert.rejects(migrateToLatest(defective));
    const tables = await tablesOf(defective);
    assert.deepEqual(
        tables.filter((table) => table !== "schema_migrations"),
        [],
    );
    if (tables.includes("schema_migrations")) assert.deepEqual(await recordedMigrations(defective), []);
    await defective.destroy();

    const real = await connect();
    assert.deepEqual(await migrateToLatest(real), ALL_NAMES);
});

void test("dos DataSource migrando a la vez sobre una base vacía aplican {9, 0} sin error", async () => {
    const first = await connect({ dropSchema: true });
    const second = await connect();
    const results = await Promise.all([migrateToLatest(first), migrateToLatest(second)]);
    assert.deepEqual(results.map((applied) => applied.length).sort(), [0, ALL_NAMES.length]);
    assert.deepEqual(await recordedMigrations(first), ALL_NAMES);
});

void test("con el candado ocupado falla con MigrationLockTimeoutError sin aplicar nada y luego se libera", async () => {
    const dataSource = await connect({ dropSchema: true });
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    await holder.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
        await assert.rejects(migrateToLatest(dataSource, { lockTimeoutMs: 300 }), MigrationLockTimeoutError);
        assert.deepEqual(await tablesOf(dataSource), []);
    } finally {
        await holder.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
        await holder.release();
    }
    assert.deepEqual(await migrateToLatest(dataSource, { lockTimeoutMs: 300 }), ALL_NAMES);
    const probe = dataSource.createQueryRunner();
    await probe.connect();
    try {
        const rows = (await probe.query("SELECT pg_try_advisory_lock($1) AS locked", [MIGRATION_LOCK_KEY])) as {
            locked: boolean;
        }[];
        assert.equal(rows[0].locked, true);
        await probe.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    } finally {
        await probe.release();
    }
});

void test("detector (a) el schema builder no propone cambios sobre la base migrada", async () => {
    const dataSource = await migrated();
    const plan = await dataSource.driver.createSchemaBuilder().log();
    assert.deepEqual(unexpectedChanges(plan), []);
});

void test("detector (b) el catálogo migrado es idéntico al de la base de referencia sincronizada", async () => {
    const dataSource = await migrated();
    const reference = await openReferenceDataSource();
    open.push(reference);
    assert.deepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
});

void test("control negativo — un CHECK alterado con el mismo nombre lo ve (b) y no (a)", async () => {
    const dataSource = await migrated();
    const reference = await openReferenceDataSource();
    open.push(reference);
    const expected = await schemaSnapshot(reference);
    await dataSource.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
    await dataSource.query(`ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('SYSTEM_ADMIN'))`);
    try {
        const plan = await dataSource.driver.createSchemaBuilder().log();
        assert.deepEqual(unexpectedChanges(plan), []);
        assert.notDeepEqual(await schemaSnapshot(dataSource), expected);
    } finally {
        await dataSource.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
        await dataSource.query(
            `ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('SYSTEM_ADMIN', 'MEMBER', 'READER'))`,
        );
    }
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
});

void test("control negativo — un índice borrado lo ven (a) y (b)", async () => {
    const dataSource = await migrated();
    const reference = await openReferenceDataSource();
    open.push(reference);
    const expected = await schemaSnapshot(reference);
    await dataSource.query(`DROP INDEX "ix_accounts_user_id"`);
    try {
        const plan = await dataSource.driver.createSchemaBuilder().log();
        assert.ok(plan.upQueries.some((query) => query.query.includes("ix_accounts_user_id")));
        assert.notDeepEqual(await schemaSnapshot(dataSource), expected);
    } finally {
        await dataSource.query(`CREATE INDEX "ix_accounts_user_id" ON "accounts" ("user_id")`);
    }
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
});

void test("un EntitySchema sin migración lo detectan (a) y (b); una tabla sin EntitySchema, (b)", async () => {
    const phantom = new EntitySchema({
        name: "phantom_things",
        tableName: "phantom_things",
        columns: { id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_phantom_things" } },
    });
    const dataSource = await migrated();
    const withPhantom = await connect({ entities: [...entitySchemas, phantom] });
    const plan = await withPhantom.driver.createSchemaBuilder().log();
    assert.ok(plan.upQueries.some((query) => query.query.includes("phantom_things")));

    const reference = await openReferenceDataSource({ entities: [...entitySchemas, phantom] });
    open.push(reference);
    assert.notDeepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
    await reference.destroy();

    const plain = await openReferenceDataSource();
    open.push(plain);
    await dataSource.query(`CREATE TABLE "stray_table" ("id" integer)`);
    try {
        assert.notDeepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(plain));
    } finally {
        await dataSource.query(`DROP TABLE "stray_table"`);
    }
});

void test("assertSchemaUpToDate rechaza una base vacía sin crear schema_migrations", async () => {
    const dataSource = await connect({ dropSchema: true });
    await assert.rejects(assertSchemaUpToDate(dataSource), SchemaNotReadyError);
    assert.deepEqual(await tablesOf(dataSource), []);
});

void test("assertSchemaUpToDate rechaza con una migración pendiente y acepta la base al día", async () => {
    const partial = await connect({ dropSchema: true, migrations: migrations.slice(0, 2) });
    await migrateToLatest(partial);
    await partial.destroy();
    const all = await connect();
    await assert.rejects(assertSchemaUpToDate(all), SchemaNotReadyError);
    await migrateToLatest(all);
    await assertSchemaUpToDate(all);
});

void test("una migración registrada en la base que el código no conoce no bloquea", async () => {
    const dataSource = await migrated();
    await dataSource.query(
        `INSERT INTO schema_migrations ("timestamp", name) VALUES (9999999999999, 'FromTheFuture9999999999999')`,
    );
    await assertSchemaUpToDate(dataSource);
});

interface CategoryRow {
    id: string;
    nombre: string;
    creado_en: Date;
    actualizado_en: Date;
}

async function categories(dataSource: DataSource): Promise<CategoryRow[]> {
    return dataSource.query<CategoryRow[]>(
        `SELECT id, nombre, creado_en, actualizado_en FROM categorias_gasto ORDER BY seq`,
    );
}

void test("migrar siembra exactamente el catálogo base y sembrar de nuevo no duplica", async () => {
    const dataSource = await migrated();
    const rows = await categories(dataSource);
    assert.deepEqual(
        rows.map((row) => ({ id: row.id, name: row.nombre })),
        BASE_EXPENSE_CATEGORIES.map((category) => ({ id: category.id, name: category.name })),
    );
    for (const row of rows) {
        assert.equal(row.creado_en.getTime(), BASE_CATALOG_CREATED_AT.getTime());
        assert.equal(row.actualizado_en.getTime(), BASE_CATALOG_CREATED_AT.getTime());
    }
    assert.deepEqual(await migrateToLatest(dataSource), []);
    assert.equal((await categories(dataSource)).length, 7);
});

void test("revertir la migración del catálogo elimina las categorías con su tabla y volver a migrar las restaura", async () => {
    const dataSource = await migrated();
    for (const name of [...ALL_NAMES.slice(5)].reverse()) {
        assert.equal(await revertLastMigration(dataSource), name);
    }
    const tables = await tablesOf(dataSource);
    assert.ok(!tables.includes("categorias_gasto"));
    assert.ok(tables.includes("grupos_hogar"));
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES.slice(5));
    assert.equal((await categories(dataSource)).length, 7);
});

void test("revertir las cuatro migraciones nuevas devuelve el esquema idéntico al de antes de aplicarlas", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 4) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect();
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES.slice(4));
    for (const name of [...ALL_NAMES.slice(4)].reverse()) {
        assert.equal(await revertLastMigration(dataSource), name);
    }
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await tablesOf(dataSource), [
        "accounts",
        "installment_purchases",
        "movements",
        "schema_migrations",
        "users",
    ]);
});

void test("la migración de presupuestos crea la tabla con sus índices y restricciones y su down deja el esquema previo", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 7) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 8) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[7]]);
    assert.ok((await tablesOf(dataSource)).includes("presupuestos"));
    const indexes = await dataSource.query<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'presupuestos' ORDER BY indexname`,
    );
    assert.deepEqual(
        indexes.map((row) => row.indexname),
        ["ix_presupuestos_categoria_id", "ix_presupuestos_grupo_periodo", "pk_presupuestos"],
    );
    const constraints = await dataSource.query<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'presupuestos'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_presupuestos_monto",
            "ck_presupuestos_periodo",
            "fk_presupuestos_categoria",
            "fk_presupuestos_creador",
            "fk_presupuestos_grupo",
            "pk_presupuestos",
        ],
    );
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[7]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[7]]);
});

void test("la migración de saldos cruzados crea la tabla con su PK, FKs y CHECK y su down deja el esquema previo", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 8) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 9) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[8]]);
    assert.ok((await tablesOf(dataSource)).includes("saldos_cruzados"));
    const constraints = await dataSource.query<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'saldos_cruzados'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_saldos_cruzados_orden",
            "fk_saldos_cruzados_grupo",
            "fk_saldos_cruzados_usuario_a",
            "fk_saldos_cruzados_usuario_b",
            "pk_saldos_cruzados",
        ],
    );
    const [amount] = await dataSource.query<{ column_default: string; is_nullable: string }[]>(
        `SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'saldos_cruzados' AND column_name = 'monto_centavos'`,
    );
    assert.equal(amount.column_default, "'0'::bigint");
    assert.equal(amount.is_nullable, "NO");
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[8]);
    assert.ok(!(await tablesOf(dataSource)).includes("saldos_cruzados"));
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[8]]);
});

void test("la migración del historial crea la tabla con su PK, FKs, CHECK e índice y su down deja el esquema previo", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 9) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 10) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[9]]);
    assert.ok((await tablesOf(dataSource)).includes("liquidacion_historial"));
    const constraints = await dataSource.query<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'liquidacion_historial'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_liquidacion_historial_cambio",
            "ck_liquidacion_historial_estado_anterior",
            "ck_liquidacion_historial_estado_nuevo",
            "ck_liquidacion_historial_notas",
            "fk_liquidacion_historial_actor",
            "fk_liquidacion_historial_liquidacion",
            "pk_liquidacion_historial",
        ],
    );
    const [index] = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_liquidacion_historial_liquidacion'`,
    );
    assert.equal(
        index.indexdef,
        "CREATE INDEX ix_liquidacion_historial_liquidacion ON public.liquidacion_historial USING btree (liquidacion_id, seq)",
    );
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[9]);
    assert.ok(!(await tablesOf(dataSource)).includes("liquidacion_historial"));
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[9]]);
});

void test("la migración de notificaciones crea la tabla, sus restricciones e índices y su down deja el esquema previo", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 10) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 11) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[10]]);
    assert.ok((await tablesOf(dataSource)).includes("notificaciones"));
    const constraints = await dataSource.query<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'notificaciones'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_notificaciones_lectura",
            "ck_notificaciones_mensaje",
            "ck_notificaciones_monto",
            "ck_notificaciones_tipo",
            "fk_notificaciones_actor",
            "fk_notificaciones_grupo",
            "fk_notificaciones_historial",
            "fk_notificaciones_liquidacion",
            "fk_notificaciones_usuario",
            "pk_notificaciones",
            "uq_notificaciones_historial_usuario",
        ],
    );
    const indexes = await dataSource.query<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
           AND indexname IN ('ix_notificaciones_usuario', 'ix_notificaciones_usuario_no_leidas', 'ix_liquidacion_historial_creado_en')`,
    );
    assert.equal(indexes.length, 3);
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[10]);
    assert.ok(!(await tablesOf(dataSource)).includes("notificaciones"));
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[10]]);
});

void test("la migración de eventos crea la tabla sin claves foráneas, sus restricciones, índices y trigger, y su down los retira", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 11) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 12) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[11]]);
    assert.ok((await tablesOf(dataSource)).includes("eventos_dominio"));
    const constraints = await dataSource.query<{ conname: string; contype: string }[]>(
        `SELECT conname, contype FROM pg_constraint WHERE conrelid = 'eventos_dominio'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_eventos_dominio_agregado",
            "ck_eventos_dominio_antes",
            "ck_eventos_dominio_despues",
            "ck_eventos_dominio_payload",
            "ck_eventos_dominio_tipo",
            "pk_eventos_dominio",
            "uq_eventos_dominio_seq",
        ],
    );
    assert.equal(
        constraints.filter((row) => row.contype === "f").length,
        0,
        "el registro no lleva claves foráneas para sobrevivir al borrado de usuarios y hogares",
    );
    const indexes = await dataSource.query<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'eventos_dominio' ORDER BY indexname`,
    );
    assert.deepEqual(
        indexes.map((row) => row.indexname),
        [
            "ix_eventos_dominio_actor",
            "ix_eventos_dominio_agregado",
            "ix_eventos_dominio_grupo",
            "ix_eventos_dominio_ocurrido_en",
            "ix_eventos_dominio_tipo",
            "pk_eventos_dominio",
            "uq_eventos_dominio_seq",
        ],
    );
    const triggers = await dataSource.query<{ tgname: string }[]>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = 'eventos_dominio'::regclass AND NOT tgisinternal`,
    );
    assert.deepEqual(
        triggers.map((row) => row.tgname),
        ["tr_eventos_dominio_inmutable"],
    );
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[11]);
    assert.ok(!(await tablesOf(dataSource)).includes("eventos_dominio"));
    const functions = await dataSource.query<unknown[]>(
        `SELECT 1 FROM pg_proc WHERE proname = 'eventos_dominio_inmutable'`,
    );
    assert.deepEqual(functions, []);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[11]]);
});

void test("la migración de auditoría crea la tabla sin claves foráneas, con evento único, restricciones, índices y trigger, y su down los retira", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 12) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 13) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[12]]);
    assert.ok((await tablesOf(dataSource)).includes("audit_logs"));
    const constraints = await dataSource.query<{ conname: string; contype: string }[]>(
        `SELECT conname, contype FROM pg_constraint WHERE conrelid = 'audit_logs'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_audit_logs_accion",
            "ck_audit_logs_antes",
            "ck_audit_logs_despues",
            "ck_audit_logs_entidad",
            "pk_audit_logs",
            "uq_audit_logs_evento",
            "uq_audit_logs_seq",
        ],
    );
    assert.equal(
        constraints.filter((row) => row.contype === "f").length,
        0,
        "la bitácora no lleva claves foráneas para sobrevivir al borrado de usuarios, hogares y eventos",
    );
    const columns = await dataSource.query<{ column_name: string; is_nullable: string }[]>(
        `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'audit_logs' ORDER BY ordinal_position`,
    );
    assert.deepEqual(
        columns.map((column) => column.column_name),
        [
            "id",
            "seq",
            "evento_id",
            "accion",
            "entidad",
            "entidad_id",
            "grupo_id",
            "actor_id",
            "ip",
            "ocurrido_en",
            "antes",
            "despues",
        ],
    );
    assert.deepEqual(
        columns.filter((column) => column.is_nullable === "YES").map((column) => column.column_name),
        ["grupo_id", "ip", "antes", "despues"],
    );
    const indexes = await dataSource.query<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'audit_logs' ORDER BY indexname`,
    );
    assert.deepEqual(
        indexes.map((row) => row.indexname),
        [
            "ix_audit_logs_accion",
            "ix_audit_logs_actor",
            "ix_audit_logs_entidad",
            "ix_audit_logs_ocurrido_en",
            "pk_audit_logs",
            "uq_audit_logs_evento",
            "uq_audit_logs_seq",
        ],
    );
    const triggers = await dataSource.query<{ tgname: string; tgtype: number }[]>(
        `SELECT tgname, tgtype FROM pg_trigger WHERE tgrelid = 'audit_logs'::regclass AND NOT tgisinternal`,
    );
    assert.deepEqual(
        triggers.map((row) => row.tgname),
        ["tr_audit_logs_inmutable"],
    );
    // bits de tgtype: 1 por fila, 2 BEFORE, 8 DELETE, 16 UPDATE (y 4 INSERT ausente)
    assert.equal(triggers[0].tgtype & 1, 1);
    assert.equal(triggers[0].tgtype & 2, 2);
    assert.equal(triggers[0].tgtype & 8, 8);
    assert.equal(triggers[0].tgtype & 16, 16);
    assert.equal(triggers[0].tgtype & 4, 0);
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[12]);
    assert.ok(!(await tablesOf(dataSource)).includes("audit_logs"));
    const functions = await dataSource.query<unknown[]>(`SELECT 1 FROM pg_proc WHERE proname = 'audit_logs_inmutable'`);
    assert.deepEqual(functions, []);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[12]]);
});

void test("la migración de seguridad amplía audit_logs: columnas, nulabilidad, CHECK condicionales, índice parcial, trigger vigente y down con y sin filas de seguridad", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 14) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const domainId = "00000000-0000-4000-8000-0000000000d1";
    await previous.query(
        `INSERT INTO audit_logs (id, evento_id, accion, entidad, entidad_id, actor_id, ocurrido_en)
         VALUES ($1, $1, 'expense.created', 'expense', $1, $1, now())`,
        [domainId],
    );
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 15) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[14]]);

    const columns = await dataSource.query<
        { column_name: string; is_nullable: string; column_default: string | null }[]
    >(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'audit_logs' ORDER BY ordinal_position`,
    );
    assert.deepEqual(
        columns.map((column) => column.column_name),
        [
            "id",
            "seq",
            "evento_id",
            "accion",
            "entidad",
            "entidad_id",
            "grupo_id",
            "actor_id",
            "ip",
            "ocurrido_en",
            "antes",
            "despues",
            "resultado",
            "motivo",
            "recurso",
            "sujeto",
        ],
    );
    assert.deepEqual(
        columns.filter((column) => column.is_nullable === "YES").map((column) => column.column_name),
        ["evento_id", "entidad_id", "grupo_id", "actor_id", "ip", "antes", "despues", "motivo", "recurso", "sujeto"],
    );
    assert.equal(columns.find((column) => column.column_name === "resultado")?.column_default, "'success'::text");
    const [existing] = await dataSource.query<{ resultado: string; motivo: string | null }[]>(
        `SELECT resultado, motivo FROM audit_logs WHERE id = $1`,
        [domainId],
    );
    assert.deepEqual(existing, { resultado: "success", motivo: null });

    const constraints = await dataSource.query<{ conname: string; contype: string }[]>(
        `SELECT conname, contype FROM pg_constraint WHERE conrelid = 'audit_logs'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_audit_logs_accion",
            "ck_audit_logs_accion_resultado",
            "ck_audit_logs_antes",
            "ck_audit_logs_despues",
            "ck_audit_logs_entidad",
            "ck_audit_logs_forma",
            "ck_audit_logs_resultado",
            "ck_audit_logs_texto",
            "pk_audit_logs",
            "uq_audit_logs_evento",
            "uq_audit_logs_seq",
        ],
    );
    assert.equal(constraints.filter((row) => row.contype === "f").length, 0);
    const [partial] = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_audit_logs_resultado'`,
    );
    assert.match(partial.indexdef, /\(resultado, seq\) WHERE \(resultado <> 'success'::text\)/);
    const [trigger] = await dataSource.query<{ tgname: string; tgenabled: string }[]>(
        `SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'audit_logs'::regclass AND NOT tgisinternal`,
    );
    assert.deepEqual(trigger, { tgname: "tr_audit_logs_inmutable", tgenabled: "O" });

    const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const insert = (columnsSql: string, valuesSql: string) =>
        dataSource.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, ${columnsSql}) VALUES ('${u(Math.floor(Math.random() * 1e9))}', ${valuesSql})`,
        );
    const failed = (action: string, extra: [string, string] = ["resultado", "'failure'"]) =>
        insert(extra[0], `'${action}', '${action.split(".")[0]}', now(), ${extra[1]}`);
    await failed("auth.login_failed");
    await assert.rejects(
        () => insert("evento_id, resultado", `'auth.login_failed', 'auth', now(), '${u(1)}', 'failure'`),
        /ck_audit_logs_forma/,
        "seguridad con evento_id",
    );
    await assert.rejects(
        () => insert("evento_id", `'expense.created', 'expense', now(), NULL`),
        /ck_audit_logs_forma/,
        "dominio sin evento_id",
    );
    await assert.rejects(
        () =>
            insert(
                "evento_id, entidad_id, actor_id, motivo",
                `'expense.created', 'expense', now(), '${u(2)}', '${u(2)}', '${u(2)}', 'bad_password'`,
            ),
        /ck_audit_logs_forma/,
        "dominio con motivo",
    );
    await assert.rejects(
        () => failed("auth.login_failed", ["resultado", "'success'"]),
        /ck_audit_logs_accion_resultado/,
    );
    await assert.rejects(() => failed("access.denied", ["resultado", "'failure'"]), /ck_audit_logs_accion_resultado/);
    await assert.rejects(
        () => failed("auth.login_failed", ["resultado", "'raro'"]),
        /ck_audit_logs_(accion_)?resultado/,
    );
    await assert.rejects(
        () => insert("resultado, sujeto", `'auth.login_failed', 'auth', now(), 'failure', 'ana@example.com'`),
        /ck_audit_logs_texto/,
        "sujeto no hex",
    );
    await assert.rejects(
        () => insert("resultado, sujeto", `'auth.login_failed', 'auth', now(), 'failure', '0123456789ABCDEF'`),
        /ck_audit_logs_texto/,
        "sujeto en mayusculas",
    );
    await assert.rejects(
        () => insert("resultado, recurso", `'access.denied', 'access', now(), 'denied', 'GET /api/v1/x?token=abc'`),
        /ck_audit_logs_texto/,
        "recurso con consulta",
    );
    await assert.rejects(
        () => insert("resultado, recurso", `'access.denied', 'access', now(), 'denied', 'GET /api/v1/a@b.co'`),
        /ck_audit_logs_texto/,
        "recurso con arroba",
    );
    await assert.rejects(
        () => insert("resultado", `'auth.login_failed', 'access', now(), 'failure'`),
        /ck_audit_logs_entidad/,
    );
    await assert.rejects(
        () => insert("resultado", `'auth.inventada', 'auth', now(), 'failure'`),
        /ck_audit_logs_accion/,
    );
    await insert("resultado, recurso", `'security.audit_suppressed', 'security', now(), 'suppressed', 'access.denied'`);

    await assert.rejects(
        () => dataSource.query(`UPDATE audit_logs SET ip = 'x' WHERE resultado = 'failure'`),
        /append-only/,
    );
    await assert.rejects(() => dataSource.query(`DELETE FROM audit_logs WHERE resultado = 'failure'`), /append-only/);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[14]);
    assert.deepEqual(await dataSource.query(`SELECT id FROM audit_logs ORDER BY id`), [{ id: domainId }]);
    const [after] = await dataSource.query<{ tgenabled: string }[]>(
        `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'audit_logs'::regclass AND NOT tgisinternal`,
    );
    assert.equal(after.tgenabled, "O");
    await assert.rejects(() => dataSource.query(`DELETE FROM audit_logs`), /append-only/);
    const snapshot = await schemaSnapshot(dataSource);
    assert.deepEqual(snapshot, expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[14]]);
    await revertLastMigration(dataSource);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
});

void test("la migración de la proyección crea tres tablas sin claves foráneas, con CHECK, índices parciales y su down las retira", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 13) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 14) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[13]]);
    const tables = ["proy_gastos", "proy_liquidaciones", "proyecciones_checkpoint"];
    for (const table of tables) assert.ok((await tablesOf(dataSource)).includes(table), table);

    const constraints = await dataSource.query<{ relname: string; conname: string; contype: string }[]>(
        `SELECT t.relname, c.conname, c.contype FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = ANY($1) ORDER BY t.relname, c.conname`,
        [tables],
    );
    assert.deepEqual(
        constraints.map((row) => `${row.relname}.${row.conname}`),
        [
            "proy_gastos.ck_proy_gastos_monto",
            "proy_gastos.ck_proy_gastos_seq",
            "proy_gastos.pk_proy_gastos",
            "proy_liquidaciones.ck_proy_liquidaciones_estado",
            "proy_liquidaciones.ck_proy_liquidaciones_monto",
            "proy_liquidaciones.ck_proy_liquidaciones_seq",
            "proy_liquidaciones.pk_proy_liquidaciones",
            "proyecciones_checkpoint.ck_proyecciones_checkpoint_seq",
            "proyecciones_checkpoint.pk_proyecciones_checkpoint",
        ],
    );
    assert.equal(constraints.filter((row) => row.contype === "f").length, 0, "la proyeccion no lleva claves foráneas");

    const indexes = await dataSource.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1)
         AND indexname LIKE 'ix_%' ORDER BY indexname`,
        [tables],
    );
    assert.deepEqual(
        indexes.map((row) => row.indexname),
        [
            "ix_proy_gastos_grupo_categoria",
            "ix_proy_gastos_grupo_fecha",
            "ix_proy_gastos_grupo_pagador",
            "ix_proy_liquidaciones_grupo_estado",
        ],
    );
    for (const index of indexes) assert.match(index.indexdef, /WHERE \(?NOT eliminado\)?/, index.indexname);

    const probe = (sql: string) => dataSource.query(sql);
    const id = "00000000-0000-4000-8000-000000000001";
    await assert.rejects(
        () => probe(`INSERT INTO proy_gastos VALUES ('${id}', '${id}', '${id}', '${id}', 0, now(), false, 1)`),
        /ck_proy_gastos_monto/,
    );
    await assert.rejects(
        () => probe(`INSERT INTO proy_gastos VALUES ('${id}', '${id}', '${id}', '${id}', 5, now(), false, 0)`),
        /ck_proy_gastos_seq/,
    );
    await assert.rejects(
        () =>
            probe(
                `INSERT INTO proy_liquidaciones VALUES ('${id}', '${id}', '${id}', '${id}', 5, 'INVENTADO', false, 1)`,
            ),
        /ck_proy_liquidaciones_estado/,
    );
    await assert.rejects(
        () => probe(`INSERT INTO proyecciones_checkpoint VALUES ('x', -1, now())`),
        /ck_proyecciones_checkpoint_seq/,
    );
    await probe(`INSERT INTO proy_gastos VALUES ('${id}', '${id}', '${id}', '${id}', 5, now(), false, 1)`);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[13]);
    for (const table of tables) assert.ok(!(await tablesOf(dataSource)).includes(table), table);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[13]]);
});

void test("el CHECK de estados de la migración de la proyección coincide con el enum del código", async () => {
    const dataSource = await migrated();
    const [row] = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'ck_proy_liquidaciones_estado'`,
    );
    const stored = [...row.definition.matchAll(/'([A-Z_]+)'::text/g)].map((match) => match[1]).sort();
    assert.deepEqual(stored, Object.values(SettlementStatus).sort());
});

void test("el CHECK de acciones de la migración congelada coincide con el catálogo del código", async () => {
    const dataSource = await migrated();
    const [row] = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'ck_audit_logs_accion'`,
    );
    const stored = [...row.definition.matchAll(/'([a-z_.]+)'::text/g)].map((match) => match[1]).sort();
    assert.deepEqual(stored, [...ALL_AUDIT_ACTIONS].sort());
    const [entity] = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'ck_audit_logs_entidad'`,
    );
    const entities = [...entity.definition.matchAll(/'([a-z_]+)'::text/g)].map((match) => match[1]);
    assert.deepEqual(entities.filter((name) => name !== "").sort(), [...ALL_AUDIT_ENTITIES].sort());
});

void test("los índices de expresión existen tras migrar y no hay otros", async () => {
    const dataSource = await migrated();
    const rows = await dataSource.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND split_part(indexdef, ' WHERE ', 1) ~* '(lower|upper|btrim|coalesce)\\('`,
    );
    assert.deepEqual(
        rows.map((row) => row.indexname).sort(),
        EXPRESSION_INDEXES.filter((index) => index.kind === "expression")
            .map((index) => index.name)
            .sort(),
    );
    assert.match(
        rows.find((row) => row.indexname === "uq_categorias_gasto_nombre")?.indexdef ?? "",
        /UNIQUE INDEX uq_categorias_gasto_nombre ON public\.categorias_gasto USING btree \(lower\(nombre\)\)/,
    );
});

void test("todo índice cuya definición incluye una expresión está declarado en la lista de índices de expresión", async () => {
    const dataSource = await migrated();
    const rows = await dataSource.query<{ indexname: string }[]>(
        `SELECT c.relname AS indexname
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         WHERE c.relnamespace = 'public'::regnamespace AND i.indexprs IS NOT NULL`,
    );
    assert.deepEqual(
        rows.map((row) => row.indexname).sort(),
        EXPRESSION_INDEXES.filter((index) => index.kind === "expression")
            .map((index) => index.name)
            .sort(),
    );
});

void test("control negativo: sin el índice de expresión la base de referencia y la migrada difieren", async () => {
    const dataSource = await migrated();
    const reference = await openReferenceDataSource();
    open.push(reference);
    await dataSource.query(`DROP INDEX "uq_categorias_gasto_nombre"`);
    try {
        assert.notDeepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
    } finally {
        await dataSource.query(EXPRESSION_INDEXES[0].createSql);
    }
    assert.deepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
});

void test("control negativo: el índice de la bandeja (orden descendente) está en la lista y sin él hay deriva", async () => {
    const dataSource = await migrated();
    const reference = await openReferenceDataSource();
    open.push(reference);
    const inbox = EXPRESSION_INDEXES.find((index) => index.name === "ix_notificaciones_usuario");
    assert.ok(inbox);
    await dataSource.query(`DROP INDEX "ix_notificaciones_usuario"`);
    try {
        assert.notDeepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
    } finally {
        await dataSource.query(inbox.createSql);
    }
    assert.deepEqual(await schemaSnapshot(dataSource), await schemaSnapshot(reference));
});

void test("la migración de índices de reportes crea dos índices parciales cubrientes y su down los retira", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 15) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, 16) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[15]]);

    const rows = await dataSource.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('ix_gastos_reporte', 'ix_movements_reporte') ORDER BY indexname`,
    );
    assert.equal(rows.length, 2);
    assert.match(
        rows[0].indexdef,
        /\(grupo_id, fecha\) INCLUDE \(id, categoria_id, pagado_por, monto_centavos\) WHERE \(eliminado_en IS NULL\)/,
    );
    assert.match(
        rows[1].indexdef,
        /\(account_id, date\) INCLUDE \(category, amount_cents\) WHERE \(type = 'EXPENSE'::text\)/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[15]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[15]]);
});

void test("la migración de préstamos crea tablas, índices y CHECK, amplía los catálogos de eventos y su down restaura el esquema previo", async () => {
    const last = 18;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const tables = await tablesOf(dataSource);
    assert.ok(tables.includes("prestamos") && tables.includes("abonos_prestamo"));
    const constraints = await dataSource.query<{ conname: string }[]>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'prestamos'::regclass ORDER BY conname`,
    );
    assert.deepEqual(
        constraints.map((row) => row.conname),
        [
            "ck_prestamos_descripcion",
            "ck_prestamos_estado",
            "ck_prestamos_liquidacion",
            "ck_prestamos_monto",
            "ck_prestamos_partes",
            "ck_prestamos_saldo",
            "fk_prestamos_creador",
            "fk_prestamos_grupo",
            "fk_prestamos_liquidador",
            "fk_prestamos_prestamista",
            "fk_prestamos_prestatario",
            "pk_prestamos",
        ],
    );
    const eventId = "11111111-1111-4111-8111-111111111111";
    await dataSource.query(
        `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
         VALUES ($1, 'loan.registered', 'loan', $1, $1, now(), '{}')`,
        [eventId],
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio WHERE agregado = 'loan'`)).length,
        0,
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("la migración de inversiones crea tablas, índices y CHECK, amplía los catálogos de eventos y su down restaura el esquema previo", async () => {
    const last = 19;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const tables = await tablesOf(dataSource);
    for (const table of ["inversiones", "aportes_inversion", "rendimientos_inversion"]) {
        assert.ok(tables.includes(table), table);
    }
    const constraintsOf = async (table: string) =>
        (
            await dataSource.query<{ conname: string }[]>(
                `SELECT conname FROM pg_constraint WHERE conrelid = '${table}'::regclass ORDER BY conname`,
            )
        ).map((row) => row.conname);
    assert.deepEqual(await constraintsOf("inversiones"), [
        "ck_inversiones_estado",
        "ck_inversiones_invertido",
        "ck_inversiones_nombre",
        "ck_inversiones_rendimiento_esperado",
        "fk_inversiones_creador",
        "fk_inversiones_grupo",
        "pk_inversiones",
    ]);
    assert.deepEqual(await constraintsOf("aportes_inversion"), [
        "ck_aportes_inversion_monto",
        "fk_aportes_inversion_grupo",
        "fk_aportes_inversion_inversion",
        "fk_aportes_inversion_usuario",
        "pk_aportes_inversion",
    ]);
    assert.deepEqual(await constraintsOf("rendimientos_inversion"), [
        "ck_rendimientos_inversion_descripcion",
        "ck_rendimientos_inversion_monto",
        "fk_rendimientos_inversion_grupo",
        "fk_rendimientos_inversion_inversion",
        "fk_rendimientos_inversion_registrador",
        "pk_rendimientos_inversion",
    ]);
    const eventId = "11111111-1111-4111-8111-111111111111";
    for (const type of ["investment.created", "investment.contribution_registered", "investment.return_registered"]) {
        await dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), $2, 'investment', $1, $1, now(), '{}')`,
            [eventId, type],
        );
    }
    await assert.rejects(
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), 'investment.created', 'loan', $1, $1, now(), '{}')`,
            [eventId],
        ),
        /ck_eventos_dominio_agregado/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio WHERE agregado = 'investment'`)).length,
        0,
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("la migración de listas de compras crea tablas, índices y CHECK, amplía los catálogos de eventos y su down restaura el esquema previo", async () => {
    const last = 20;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const tables = await tablesOf(dataSource);
    for (const table of ["listas_compras", "items_lista_compras"]) {
        assert.ok(tables.includes(table), table);
    }
    const constraintsOf = async (table: string) =>
        (
            await dataSource.query<{ conname: string }[]>(
                `SELECT conname FROM pg_constraint WHERE conrelid = '${table}'::regclass ORDER BY conname`,
            )
        ).map((row) => row.conname);
    assert.deepEqual(await constraintsOf("listas_compras"), [
        "ck_listas_compras_estado",
        "ck_listas_compras_nombre",
        "fk_listas_compras_creador",
        "fk_listas_compras_grupo",
        "pk_listas_compras",
    ]);
    assert.deepEqual(await constraintsOf("items_lista_compras"), [
        "ck_items_lista_compras_cantidad",
        "ck_items_lista_compras_compra",
        "ck_items_lista_compras_nombre",
        "ck_items_lista_compras_precio_compra",
        "ck_items_lista_compras_precio_estimado",
        "fk_items_lista_compras_agregador",
        "fk_items_lista_compras_comprador",
        "fk_items_lista_compras_grupo",
        "fk_items_lista_compras_lista",
        "pk_items_lista_compras",
    ]);
    const eventId = "11111111-1111-4111-8111-111111111111";
    for (const type of ["shopping_list.created", "shopping_list.item_added", "shopping_list.item_purchased"]) {
        await dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), $2, 'shopping_list', $1, $1, now(), '{}')`,
            [eventId, type],
        );
    }
    await assert.rejects(
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), 'shopping_list.created', 'investment', $1, $1, now(), '{}')`,
            [eventId],
        ),
        /ck_eventos_dominio_agregado/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio WHERE agregado = 'shopping_list'`)).length,
        0,
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("la migración de índices por fecha de movimientos conserva los datos, crea ambos índices y su down los retira", async () => {
    const last = 22;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const userId = "55555555-5555-4555-8555-555555555551";
    const [debit, card] = ["55555555-5555-4555-8555-5555555555a1", "55555555-5555-4555-8555-5555555555a2"];
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ($1, 'idx@example.test', 'h', 'Idx', 'MEMBER', now())`,
        [userId],
    );
    await previous.query(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, created_at)
         VALUES ($1, $3, 'Debito', 'DEBIT', 0, NULL, now()), ($2, $3, 'Tarjeta', 'CREDIT', 0, 100000, now())`,
        [debit, card, userId],
    );
    await previous.query(
        `INSERT INTO movements (id, account_id, destination_account_id, type, amount_cents, category, description, date, created_at)
         VALUES (gen_random_uuid(), $1, NULL, 'EXPENSE', 100, 'GROCERIES', 'previo', now(), now()),
                (gen_random_uuid(), $1, $2, 'TRANSFER', 200, NULL, 'abono', now(), now())`,
        [debit, card],
    );
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const rows = await dataSource.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('ix_movements_account_date', 'ix_movements_destination_date') ORDER BY indexname`,
    );
    assert.equal(rows.length, 2);
    assert.match(rows[0].indexdef, /\(account_id, date\)$/);
    assert.match(rows[1].indexdef, /\(destination_account_id, date\) WHERE \(destination_account_id IS NOT NULL\)$/);
    assert.equal(
        (await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM movements`))[0].total,
        "2",
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM movements`))[0].total,
        "2",
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("R5: la migración de dias para pagar conserva las cuentas, agrega la columna y los CHECK y su down los retira", async () => {
    const last = 23;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const userId = "66666666-6666-4666-8666-666666666661";
    const [debit, card] = ["66666666-6666-4666-8666-6666666666a1", "66666666-6666-4666-8666-6666666666a2"];
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ($1, 'due@example.test', 'h', 'Due', 'MEMBER', now())`,
        [userId],
    );
    await previous.query(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, cut_off_day, created_at)
         VALUES ($1, $3, 'Debito', 'DEBIT', 0, NULL, NULL, now()), ($2, $3, 'Tarjeta', 'CREDIT', 0, 100000, 15, now())`,
        [debit, card, userId],
    );
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const rows = await dataSource.query<{ id: string; payment_due_days: number | null }[]>(
        `SELECT id, payment_due_days FROM accounts ORDER BY name`,
    );
    assert.deepEqual(
        rows.map((row) => row.payment_due_days),
        [null, null],
    );
    await dataSource.query(`UPDATE accounts SET payment_due_days = 20 WHERE id = $1`, [card]);
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET payment_due_days = 29 WHERE id = $1`, [card]),
        /ck_accounts_payment_due_days/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET payment_due_days = 5, cut_off_day = 10 WHERE id = $1`, [debit]),
        /ck_accounts_payment_due_credit_cutoff/,
    );
    await dataSource.query(`UPDATE accounts SET payment_due_days = NULL WHERE id = $1`, [card]);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM accounts`))[0].total, "2");
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("R17: la migración de cargo automático reserva lo que falta de las compras activas, rellena el ciclo y su down conserva las filas", async () => {
    const last = 24;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const userId = "77777777-7777-4777-8777-777777777771";
    const [debit, card, other] = [
        "77777777-7777-4777-8777-7777777777a1",
        "77777777-7777-4777-8777-7777777777a2",
        "77777777-7777-4777-8777-7777777777a3",
    ];
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ($1, 'auto@example.test', 'h', 'Auto', 'MEMBER', now())`,
        [userId],
    );
    await previous.query(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, cut_off_day, created_at)
         VALUES ($1, $4, 'Debito', 'DEBIT', 0, NULL, NULL, now()),
                ($2, $4, 'Tarjeta', 'CREDIT', 400000, 500000, 15, now()),
                ($3, $4, 'Sin corte', 'CREDIT', 0, 500000, NULL, now())`,
        [debit, card, other, userId],
    );
    const purchase = (id: string, account: string, paid: number, advanced: number, active: boolean): Promise<unknown> =>
        previous.query(
            `INSERT INTO installment_purchases (id, account_id, description, total_amount_cents, total_installments, paid_installments, advanced_installments, monthly_payment_cents, active, start_date, created_at)
             VALUES ($1, $2, 'Compra', 120000, 12, $3, $4, 10000, $5, '2026-03-20T18:00:00Z', now())`,
            [id, account, paid, advanced, active],
        );
    await purchase("77777777-7777-4777-8777-7777777777b1", card, 2, 1, true);
    await purchase("77777777-7777-4777-8777-7777777777b2", card, 0, 0, true);
    await purchase("77777777-7777-4777-8777-7777777777b3", card, 12, 0, false);
    await purchase("77777777-7777-4777-8777-7777777777b4", other, 1, 0, true);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const accounts = await dataSource.query<
        { name: string; reserved: string; cycle: string | null; balance: string }[]
    >(
        `SELECT name, installment_reserved_cents AS reserved, cut_off_day_purchase_cycle AS cycle, balance_cents AS balance FROM accounts ORDER BY name`,
    );
    assert.deepEqual(accounts, [
        { name: "Debito", reserved: "0", cycle: null, balance: "0" },
        { name: "Sin corte", reserved: "110000", cycle: "NEXT", balance: "0" },
        { name: "Tarjeta", reserved: "210000", cycle: "NEXT", balance: "400000" },
    ]);
    const purchases = await dataSource.query<{ charge_day: number; next_charge_date: string | null }[]>(
        `SELECT charge_day, next_charge_date FROM installment_purchases ORDER BY id`,
    );
    assert.deepEqual(purchases, [
        { charge_day: 15, next_charge_date: null },
        { charge_day: 15, next_charge_date: null },
        { charge_day: 15, next_charge_date: null },
        { charge_day: 20, next_charge_date: null },
    ]);
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET installment_reserved_cents = -1 WHERE id = $1`, [card]),
        /ck_accounts_installment_reserved/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET installment_reserved_cents = 5 WHERE id = $1`, [debit]),
        /ck_accounts_installment_reserved_credit/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET cut_off_day_purchase_cycle = 'LATER' WHERE id = $1`, [card]),
        /ck_accounts_purchase_cycle/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET cut_off_day_purchase_cycle = 'CLOSING' WHERE id = $1`, [other]),
        /ck_accounts_purchase_cycle_closing/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE accounts SET cut_off_day_purchase_cycle = 'NEXT' WHERE id = $1`, [debit]),
        /ck_accounts_purchase_cycle_credit/,
    );
    await dataSource.query(`UPDATE accounts SET balance_cents = 900000 WHERE id = $1`, [card]);
    await dataSource.query(`UPDATE accounts SET balance_cents = 400000 WHERE id = $1`, [card]);

    const movement = (id: string, number: number | null): Promise<unknown> =>
        dataSource.query(
            `INSERT INTO movements (id, account_id, type, amount_cents, description, date, created_at, installment_purchase_id, installment_number)
             VALUES ($1, $2, 'EXPENSE', 10000, 'cargo', now(), now(), '77777777-7777-4777-8777-7777777777b1', $3)`,
            [id, card, number],
        );
    await movement("77777777-7777-4777-8777-7777777777c1", 1);
    await assert.rejects(movement("77777777-7777-4777-8777-7777777777c2", 1), /uq_movements_installment_number/);
    await movement("77777777-7777-4777-8777-7777777777c3", null);
    await movement("77777777-7777-4777-8777-7777777777c4", null);
    await assert.rejects(movement("77777777-7777-4777-8777-7777777777c5", 0), /ck_movements_installment_number/);
    await dataSource.query(`DELETE FROM movements`);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM accounts`))[0].total, "3");
    assert.equal(
        (await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM installment_purchases`))[0].total,
        "4",
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("R12: la migración del abono parcial rellena 0, impone sus dos CHECK y su down conserva las filas", async () => {
    const last = 25;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const userId = "77777777-7777-4777-8777-777777777781";
    const card = "77777777-7777-4777-8777-7777777777c1";
    const purchase = "77777777-7777-4777-8777-7777777777d1";
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ($1, 'parcial@example.test', 'h', 'Parcial', 'MEMBER', now())`,
        [userId],
    );
    await previous.query(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, cut_off_day, created_at)
         VALUES ($1, $2, 'Tarjeta', 'CREDIT', 0, 500000, 15, now())`,
        [card, userId],
    );
    await previous.query(
        `INSERT INTO installment_purchases (id, account_id, description, total_amount_cents, total_installments, paid_installments, advanced_installments, monthly_payment_cents, active, charge_day, start_date, created_at)
         VALUES ($1, $2, 'Compra', 3000, 10, 1, 2, 300, true, 15, '2026-03-20T18:00:00Z', now())`,
        [purchase, card],
    );
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const [row] = await dataSource.query<{ partial_paid_cents: string }[]>(
        `SELECT partial_paid_cents FROM installment_purchases WHERE id = $1`,
        [purchase],
    );
    assert.equal(row.partial_paid_cents, "0");
    await assert.rejects(
        dataSource.query(`UPDATE installment_purchases SET partial_paid_cents = -1 WHERE id = $1`, [purchase]),
        /ck_installment_purchases_partial_nonneg/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE installment_purchases SET partial_paid_cents = 300 WHERE id = $1`, [purchase]),
        /ck_installment_purchases_partial_lt_monthly/,
    );
    await dataSource.query(`UPDATE installment_purchases SET partial_paid_cents = 299 WHERE id = $1`, [purchase]);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    const [kept] = await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM installment_purchases`);
    assert.equal(kept.total, "1");
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const [reset] = await dataSource.query<{ partial_paid_cents: string }[]>(
        `SELECT partial_paid_cents FROM installment_purchases WHERE id = $1`,
        [purchase],
    );
    assert.equal(reset.partial_paid_cents, "0");
});

void test("R9: la migración de contactos crea la tabla con sus CHECK e índices únicos, amplía los catálogos y su down restaura el esquema previo", async () => {
    const last = 26;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    assert.ok((await tablesOf(dataSource)).includes("contactos"));
    const constraints = (
        await dataSource.query<{ conname: string }[]>(
            `SELECT conname FROM pg_constraint WHERE conrelid = 'contactos'::regclass ORDER BY conname`,
        )
    ).map((row) => row.conname);
    assert.deepEqual(constraints, [
        "ck_contactos_archivado",
        "ck_contactos_correo",
        "ck_contactos_nombre",
        "ck_contactos_nombre_normalizado",
        "fk_contactos_usuario",
        "pk_contactos",
    ]);
    const indexes = (
        await dataSource.query<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE tablename = 'contactos' ORDER BY indexname`,
        )
    ).map((row) => row.indexname);
    assert.deepEqual(indexes, [
        "ix_contactos_usuario",
        "pk_contactos",
        "uq_contactos_usuario_correo",
        "uq_contactos_usuario_nombre_activo",
    ]);

    const eventId = "11111111-1111-4111-8111-111111111111";
    for (const type of ["created", "updated", "archived", "restored", "deleted"]) {
        await dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), $2, 'contact', $1, $1, now(), '{}')`,
            [eventId, `contact.${type}`],
        );
    }
    await assert.rejects(
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), 'contact.created', 'account', $1, $1, now(), '{}')`,
            [eventId],
        ),
        /ck_eventos_dominio_agregado/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio WHERE agregado = 'contact'`)).length,
        0,
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("R23: la migracion de deudas personales crea tablas, CHECK e indices unicos, amplia catalogos y su down restaura el esquema previo", async () => {
    const last = 27;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const tables = await tablesOf(dataSource);
    assert.ok(tables.includes("deudas_personales") && tables.includes("cobros_deuda_personal"));
    const indexes = (
        await dataSource.query<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE tablename IN ('deudas_personales', 'cobros_deuda_personal', 'movements') AND indexname LIKE 'uq\\_%' ORDER BY indexname`,
        )
    ).map((row) => row.indexname);
    for (const name of [
        "uq_deudas_personales_clave",
        "uq_deudas_personales_compra_contacto",
        "uq_deudas_personales_prestamo",
        "uq_cobros_deuda_personal_clave",
        "uq_movements_cobro_deuda_personal",
    ]) {
        assert.ok(indexes.includes(name), name);
    }
    const columns = (
        await dataSource.query<{ column_name: string }[]>(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'movements' AND column_name IN ('es_prestamo_efectivo', 'cobro_deuda_personal_id')`,
        )
    ).length;
    assert.equal(columns, 2);

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("R22: la migracion de deudas del hogar crea tablas, CHECK e indices unicos, amplia catalogos y su down con datos restaura el esquema previo", async () => {
    const last = 28;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    // Los repositorios actuales escriben la columna del vinculo gasto-lista, asi que los datos se siembran con esa migracion aplicada y se revierte primero.
    const dataSource = await connect({ migrations: migrations.slice(0, last + 1) });
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES.slice(last - 1, last + 1));
    const tables = await tablesOf(dataSource);
    assert.ok(tables.includes("deudas_hogar") && tables.includes("cobros_deuda_hogar"));
    const indexes = (
        await dataSource.query<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE tablename IN ('deudas_hogar', 'cobros_deuda_hogar', 'notificaciones') AND indexname LIKE 'uq\\_%' ORDER BY indexname`,
        )
    ).map((row) => row.indexname);
    for (const name of [
        "uq_deudas_hogar_gasto_deudor",
        "uq_deudas_hogar_clave",
        "uq_cobros_deuda_hogar_clave",
        "uq_notificaciones_deuda_hogar_origen",
    ]) {
        assert.ok(indexes.includes(name), name);
    }
    const columns = await dataSource.query<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'notificaciones' AND column_name IN ('deuda_hogar_id', 'clave_origen')`,
    );
    assert.equal(columns.length, 2);

    const repos = createPostgresRepositories(dataSource);
    const world = await withAccountColumns(dataSource, async () => {
        await seedFixtures(repos);
        return seedDebtWorld(repos);
    });
    const debt = world.debtOn((await withCategoryColumns(dataSource, () => world.expense())).id);
    await withReminderColumns(dataSource, async () => {
        await repos.householdDebtRepository.save(debt);
        await repos.householdDebtCollectionRepository.save(
            HouseholdDebtCollection.create({
                id: crypto.randomUUID(),
                debtId: debt.id,
                groupId: debt.groupId,
                amountInCents: 100,
                remainingAfterInCents: 2_900,
                collectedBy: debt.creditorUserId,
            }),
        );
        await repos.notificationRepository.createMany([
            Notification.createForHouseholdDebt({
                id: crypto.randomUUID(),
                userId: debt.debtorUserId,
                type: NotificationType.HOUSEHOLD_DEBT_CREATED,
                householdDebtId: debt.id,
                groupId: debt.groupId,
                actorUserId: debt.creditorUserId,
                originKey: "created",
                amountInCents: 3_000,
                message: "Aviso",
            }),
        ]);
    });
    const eventId = debt.id;
    await dataSource.query(
        `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
         VALUES (gen_random_uuid(), 'household_debt.created', 'household_debt', $1, $1, now(), '{}')`,
        [eventId],
    );
    await dataSource.query(
        `INSERT INTO audit_logs (id, evento_id, accion, entidad, entidad_id, actor_id, ocurrido_en)
         VALUES (gen_random_uuid(), (SELECT id FROM eventos_dominio WHERE agregado = 'household_debt' LIMIT 1), 'household_debt.created', 'household_debt', $1, $1, now())`,
        [eventId],
    );
    await assert.rejects(
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), 'household_debt.created', 'account', $1, $1, now(), '{}')`,
            [eventId],
        ),
        /ck_eventos_dominio_agregado/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last]);
    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    for (const sql of [
        `SELECT 1 FROM eventos_dominio WHERE agregado = 'household_debt'`,
        `SELECT 1 FROM audit_logs WHERE entidad = 'household_debt'`,
        `SELECT 1 FROM notificaciones WHERE tipo LIKE 'HOUSEHOLD\\_DEBT\\_%'`,
    ]) {
        assert.equal((await dataSource.query<unknown[]>(sql)).length, 0, sql);
    }
    assert.deepEqual(await migrateToLatest(dataSource), ALL_NAMES.slice(last - 1, last + 1));
});

void test("R19: la migracion del vinculo gasto-lista agrega la columna, la FK RESTRICT y el indice parcial y su down con datos restaura el esquema previo", async () => {
    const last = 29;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const column = await dataSource.query<{ is_nullable: string; data_type: string }[]>(
        `SELECT is_nullable, data_type FROM information_schema.columns WHERE table_name = 'gastos' AND column_name = 'lista_compras_id'`,
    );
    assert.deepEqual(column, [{ is_nullable: "YES", data_type: "uuid" }]);
    const foreignKey = await dataSource.query<{ confdeltype: string; target: string }[]>(
        `SELECT c.confdeltype, r.relname AS target FROM pg_constraint c JOIN pg_class r ON r.oid = c.confrelid WHERE c.conname = 'fk_gastos_lista_compras'`,
    );
    assert.deepEqual(foreignKey, [{ confdeltype: "r", target: "listas_compras" }]);
    const index = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_gastos_lista_compras'`,
    );
    assert.match(index[0].indexdef, /WHERE \(lista_compras_id IS NOT NULL\)/);

    const repos = createPostgresRepositories(dataSource);
    await withAccountColumns(dataSource, () => seedFixtures(repos));
    const listId = crypto.randomUUID();
    await repos.shoppingListRepository.save(
        ShoppingList.create({ id: listId, groupId: DEMO_GROUP_ID, name: "Despensa", createdBy: DEMO_USER_ID }),
    );
    const linked = Expense.create({
        id: crypto.randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: 1,
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        shoppingListId: listId,
        description: "Despensa",
        amountInCents: 500,
    });
    await withCategoryColumns(dataSource, async () => {
        await repos.expenseRepository.save(linked);
        assert.equal((await repos.expenseRepository.findById(linked.id))?.shoppingListId, listId);
    });
    await assert.rejects(
        dataSource.query(`DELETE FROM listas_compras WHERE id = $1`, [listId]),
        /fk_gastos_lista_compras/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM gastos WHERE id = $1`, [linked.id])).length,
        1,
        "el down conserva el gasto",
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    assert.equal((await dataSource.query<unknown[]>(`SELECT 1 FROM gastos WHERE lista_compras_id IS NULL`)).length, 1);
});

void test("R15: la migracion de pagos recurrentes crea la tabla, las columnas y el unico parcial, amplia catalogos y su down con datos conserva los movimientos", async () => {
    const last = 30;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    assert.ok((await tablesOf(dataSource)).includes("pagos_recurrentes"));
    const columns = await dataSource.query<{ column_name: string; data_type: string; is_nullable: string }[]>(
        `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'movements' AND column_name IN ('posted_date', 'recurring_payment_id', 'occurrence_date') ORDER BY column_name`,
    );
    assert.deepEqual(columns, [
        { column_name: "occurrence_date", data_type: "date", is_nullable: "YES" },
        { column_name: "posted_date", data_type: "date", is_nullable: "YES" },
        { column_name: "recurring_payment_id", data_type: "uuid", is_nullable: "YES" },
    ]);
    const unique = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_movements_recurring_occurrence'`,
    );
    assert.match(unique[0].indexdef, /WHERE \(recurring_payment_id IS NOT NULL\)/);

    const repos = createPostgresRepositories(dataSource);
    await withAccountColumns(dataSource, () => seedFixtures(repos));
    const account = Account.create({
        id: crypto.randomUUID(),
        userId: DEMO_USER_ID,
        name: "Cuenta",
        type: AccountType.DEBIT,
    });
    await repos.accountRepository.save(account);
    const payment = RecurringPayment.create({
        id: crypto.randomUUID(),
        userId: DEMO_USER_ID,
        name: "Internet",
        amountInCents: 59900,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 12,
        payMonth: null,
        startDate: { year: 2026, month: 12, day: 1 },
        accountId: account.id,
        category: MovementCategory.UTILITIES,
        processingDays: 0,
    });
    await withCategoryColumns(dataSource, () => repos.recurringPaymentRepository.save(payment));
    const movement = Movement.create({
        id: crypto.randomUUID(),
        accountId: account.id,
        type: MovementType.EXPENSE,
        amountInCents: 59900,
        description: "Internet",
        postedDate: { year: 2026, month: 12, day: 16 },
        recurringPaymentId: payment.id,
        occurrenceDate: { year: 2026, month: 12, day: 12 },
    });
    // El esquema de este punto aun no tiene las columnas que escribe el repositorio actual.
    await dataSource.query(
        `INSERT INTO movements (id, account_id, type, amount_cents, description, date, created_at, posted_date,
             recurring_payment_id, occurrence_date, es_prestamo_efectivo)
         VALUES ($1, $2, 'EXPENSE', 59900, 'Internet', now(), now(), '2026-12-16', $3, '2026-12-12', false)`,
        [movement.id, account.id, payment.id],
    );
    await assert.rejects(
        dataSource.query(`DELETE FROM pagos_recurrentes WHERE id = $1`, [payment.id]),
        /fk_movements_recurring_payment/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<unknown[]>(`SELECT 1 FROM movements WHERE id = $1`, [movement.id])).length, 1);
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    const survivor = await dataSource.query<{ recurring_payment_id: string | null }[]>(
        `SELECT recurring_payment_id FROM movements WHERE id = $1`,
        [movement.id],
    );
    assert.equal(survivor[0].recurring_payment_id, null);
});

void test("R10: la migracion de sesiones renovables crea la tabla, amplia los CHECK de la bitacora y su down con datos restaura el esquema previo", async () => {
    const last = 31;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    assert.ok((await tablesOf(dataSource)).includes("sesiones_refresco"));

    const repos = createPostgresRepositories(dataSource);
    await withAccountColumns(dataSource, () => seedFixtures(repos));
    const root = RefreshSession.open(
        {
            id: crypto.randomUUID(),
            familyId: crypto.randomUUID(),
            userId: DEMO_USER_ID,
            tokenHash: hashRefreshToken("m".repeat(43)),
            accessTokenId: crypto.randomUUID(),
            accessExpiresAt: new Date("2026-03-03T10:00:00.000Z"),
        },
        { idleTtlMs: 86_400_000, absoluteTtlMs: 5 * 86_400_000 },
        new Date("2026-03-03T09:00:00.000Z"),
    );
    await repos.refreshSessionRepository.insert(root);
    await repos.securityAuditRepository.append(
        makeSecurityEntry({ action: "auth.refresh_throttled", outcome: "throttled", reason: "rate_limited" }),
    );
    await repos.securityAuditRepository.append(makeSecurityEntry({ action: "auth.login_failed" }));
    await assert.rejects(
        dataSource.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado) VALUES ($1, 'auth.refresh_reuse_detected', 'auth', now(), 'success')`,
            [crypto.randomUUID()],
        ),
        /ck_audit_logs_accion_resultado/,
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    const left = await dataSource.query<{ accion: string }[]>(`SELECT accion FROM audit_logs ORDER BY seq`);
    assert.deepEqual(
        left.map((row) => row.accion),
        ["auth.login_failed"],
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});

void test("N65 R19: la migración de recordatorios sube, rechaza orígenes mixtos y su down con datos restaura el esquema", async () => {
    const last = migrations.findIndex((migration) => new migration().name === "PaymentReminders1793789100000") + 1;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), ["PaymentReminders1793789100000"]);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const insert = (values: { account: string | null; cutOff: string | null; key: string }) =>
        dataSource.query(
            `INSERT INTO notificaciones (id, usuario_id, tipo, cuenta_id, fecha_corte, clave_origen, fecha_vencimiento, monto_centavos, mensaje, creado_en)
             VALUES (gen_random_uuid(), $1, 'CARD_PAYMENT_REMINDER', $2, $3, $4, '2026-12-18', 100, 'aviso', now())`,
            [DEMO_USER_ID, values.account, values.cutOff, values.key],
        );
    const account = crypto.randomUUID();
    await insert({ account, cutOff: null, key: "k" });
    await assert.rejects(insert({ account, cutOff: null, key: "k" }), /uq_notificaciones_recordatorio/);
    await assert.rejects(insert({ account: null, cutOff: null, key: "a" }), /ck_notificaciones_origen/);
    await assert.rejects(insert({ account, cutOff: "2026-12-18", key: "b" }), /ck_notificaciones_origen/);
    const event = (type: string, aggregate: string) =>
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload)
             VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, now(), '{}')`,
            [type, aggregate, DEMO_USER_ID],
        );
    await event("personal_debt.due_date_changed", "personal_debt");
    await event("household_debt.due_date_changed", "household_debt");

    assert.equal(await revertLastMigration(dataSource), "PaymentReminders1793789100000");
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<unknown[]>(`SELECT 1 FROM notificaciones`)).length, 0);
    assert.equal((await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio`)).length, 0);
    await assert.rejects(event("personal_debt.due_date_changed", "personal_debt"), /ck_eventos_dominio_tipo/);
    assert.deepEqual(await migrateToLatest(dataSource), ["PaymentReminders1793789100000"]);
});

void test("R9: la migracion de preferencias crea la tabla con su FK en cascada y sus CHECK, amplia los CHECK de eventos y bitacora y su down con datos restaura el esquema previo", async () => {
    const last = 32;
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, last - 1) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    const usersBefore = await previous.query<unknown[]>(`SELECT * FROM users`);
    await previous.destroy();

    const dataSource = await connect({ migrations: migrations.slice(0, last) });
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
    assert.ok((await tablesOf(dataSource)).includes("preferencias_usuario"));
    assert.deepEqual(await dataSource.query<unknown[]>(`SELECT * FROM preferencias_usuario`), []);
    assert.deepEqual(await dataSource.query<unknown[]>(`SELECT * FROM users`), usersBefore);

    const repos = createPostgresRepositories(dataSource);
    await withAccountColumns(dataSource, () => seedFixtures(repos));
    await dataSource.query(
        `INSERT INTO preferencias_usuario (user_id, preferences, updated_at) VALUES ($1, '{"currency":"USD"}', now())`,
        [DEMO_USER_ID],
    );
    await assert.rejects(
        dataSource.query(
            `INSERT INTO preferencias_usuario (user_id, preferences, updated_at) VALUES ($1, '[]', now())`,
            [OTHER_USER_ID],
        ),
        /ck_preferencias_usuario_objeto/,
    );
    await repos.eventRepository.append(
        DomainEvent.create({
            id: crypto.randomUUID(),
            type: DomainEventType.USER_PREFERENCES_UPDATED,
            aggregate: DomainAggregate.USER_PREFERENCES,
            aggregateId: DEMO_USER_ID,
            groupId: null,
            actorId: DEMO_USER_ID,
            ipAddress: null,
            occurredAt: new Date("2026-12-10T18:00:00.000Z"),
            payload: { changed: ["currency"] },
            before: null,
            after: { currency: "USD" },
        }),
    );
    await dataSource.query(
        `INSERT INTO audit_logs (id, evento_id, accion, entidad, entidad_id, actor_id, ocurrido_en, resultado)
         VALUES ($1, $2, 'user_preferences.updated', 'user_preferences', $3, $3, now(), 'success')`,
        [crypto.randomUUID(), crypto.randomUUID(), DEMO_USER_ID],
    );

    assert.equal(await revertLastMigration(dataSource), ALL_NAMES[last - 1]);
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<unknown[]>(`SELECT 1 FROM eventos_dominio`)).length, 0);
    assert.equal(
        (await dataSource.query<unknown[]>(`SELECT 1 FROM audit_logs WHERE entidad = 'user_preferences'`)).length,
        0,
    );
    assert.deepEqual(await migrateToLatest(dataSource), [ALL_NAMES[last - 1]]);
});
