import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { MigrationInterface } from "typeorm";
import { buildDataSourceOptions } from "../src/infrastructure/postgres/data-source.js";
import { EXPRESSION_INDEXES } from "../src/infrastructure/postgres/expression-indexes.js";
import { migrations } from "../src/infrastructure/postgres/migrations/index.js";

const migrationsDir = join(import.meta.dirname, "..", "src/infrastructure/postgres/migrations");
const FILE_PATTERN = /^(\d{13})-([a-z0-9]+(?:-[a-z0-9]+)*)\.ts$/;

const files = readdirSync(migrationsDir)
    .filter((file) => file !== "index.ts")
    .sort();

function pascalCase(kebab: string): string {
    return kebab
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");
}

function timestampOf(migration: new () => MigrationInterface): number {
    return Number(/(\d{13})$/.exec(migration.name)?.[1]);
}

const config = {
    driver: "postgres",
    databaseUrl: "postgres://u:p@127.0.0.1:1/db",
    poolMax: 2,
    connectTimeoutMs: 1000,
    applicationName: "zephyrus-api",
} as const;

void test("el DataSource registra las migraciones de forma explícita y sin migrar al arrancar", () => {
    const options = buildDataSourceOptions(config);
    assert.equal(options.migrations, migrations);
    assert.equal(options.migrationsTableName, "schema_migrations");
    assert.equal(options.migrationsTransactionMode, "all");
    assert.equal(options.migrationsRun, false);
    assert.equal(options.synchronize, false);
    assert.equal(options.dropSchema, false);
    assert.equal(options.logging, false);
});

void test("las migraciones registradas siguen el orden de creación del esquema", () => {
    assert.deepEqual(
        migrations.map((migration) => new migration().name),
        [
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
        ],
    );
});

void test("todo archivo de la carpeta está en el registro y viceversa, con nombre de archivo = clase = name", async () => {
    assert.equal(files.length, migrations.length);
    const registered = new Map(migrations.map((migration) => [migration.name, migration]));
    for (const file of files) {
        const match = FILE_PATTERN.exec(file);
        assert.ok(match, `${file} no sigue <timestamp>-<kebab-name>.ts`);
        const className = `${pascalCase(match[2])}${match[1]}`;
        const exported = (await import(join(migrationsDir, file))) as Record<string, new () => MigrationInterface>;
        assert.deepEqual(Object.keys(exported), [className], file);
        assert.equal(registered.get(className), exported[className], `${className} no está registrada`);
        assert.equal(new exported[className]().name, className);
    }
});

void test("timestamps de 13 dígitos, únicos y estrictamente ascendentes en el registro", () => {
    const stamps = migrations.map(timestampOf);
    for (const stamp of stamps) assert.match(String(stamp), /^\d{13}$/);
    for (let index = 1; index < stamps.length; index += 1) {
        assert.ok(stamps[index] > stamps[index - 1], `${String(stamps[index])} no es mayor que el anterior`);
    }
});

void test("cada migración define up y down", () => {
    for (const migration of migrations) {
        assert.equal(typeof migration.prototype.up, "function", migration.name);
        assert.equal(typeof migration.prototype.down, "function", migration.name);
    }
});

void test("las migraciones solo importan tipos de typeorm, nunca dominio, aplicación ni esquemas", () => {
    for (const file of files) {
        const source = readFileSync(join(migrationsDir, file), "utf8");
        const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]);
        assert.deepEqual(imports, ["typeorm"], file);
        assert.match(source, /import type \{[^}]*\} from "typeorm"/, file);
    }
});

void test("los índices de las migraciones son exactamente los del contrato y ninguno sobre users.role", () => {
    const created = files
        .flatMap((file) =>
            [
                ...readFileSync(join(migrationsDir, file), "utf8").matchAll(/CREATE INDEX "([a-z_]+)" ON "([a-z_]+)"/g),
            ].map((match) => match[1]),
        )
        .sort();
    assert.deepEqual(created, [
        "ix_abonos_prestamo_grupo_id",
        "ix_abonos_prestamo_pagado_por",
        "ix_abonos_prestamo_prestamo",
        "ix_accounts_credit_cut_off",
        "ix_accounts_user_id",
        "ix_aportes_inversion_grupo_id",
        "ix_aportes_inversion_inversion",
        "ix_aportes_inversion_usuario_id",
        "ix_audit_logs_accion",
        "ix_audit_logs_actor",
        "ix_audit_logs_entidad",
        "ix_audit_logs_ocurrido_en",
        "ix_audit_logs_resultado",
        "ix_cobros_deuda_hogar_cobrador",
        "ix_cobros_deuda_hogar_deuda",
        "ix_cobros_deuda_hogar_grupo",
        "ix_cobros_deuda_personal_cuenta",
        "ix_cobros_deuda_personal_deuda",
        "ix_comentarios_usuario_estado",
        "ix_comentarios_usuario_usuario",
        "ix_contactos_usuario",
        "ix_deudas_hogar_acreedor",
        "ix_deudas_hogar_creador",
        "ix_deudas_hogar_deudor",
        "ix_deudas_hogar_gasto",
        "ix_deudas_hogar_grupo_estado",
        "ix_deudas_personales_acreedor_estado",
        "ix_deudas_personales_compra",
        "ix_deudas_personales_contacto",
        "ix_deudas_personales_cuenta",
        "ix_deudas_personales_movimiento",
        "ix_eventos_dominio_actor",
        "ix_eventos_dominio_agregado",
        "ix_eventos_dominio_grupo",
        "ix_eventos_dominio_ocurrido_en",
        "ix_eventos_dominio_tipo",
        "ix_gastos_categoria_id",
        "ix_gastos_categoria_propia",
        "ix_gastos_grupo_fecha",
        "ix_gastos_lista_compras",
        "ix_gastos_pagado_por",
        "ix_gastos_reporte",
        "ix_gastos_reporte",
        "ix_gastos_reporte",
        "ix_grupos_hogar_creado_por",
        "ix_installment_purchases_account_id",
        "ix_installment_purchases_categoria_propia",
        "ix_installment_purchases_next_charge",
        "ix_inversiones_creado_por",
        "ix_inversiones_grupo",
        "ix_inversiones_grupo_estado",
        "ix_invitaciones_hogar_expira",
        "ix_invitaciones_hogar_grupo",
        "ix_items_lista_compras_agregado_por",
        "ix_items_lista_compras_comprado_por",
        "ix_items_lista_compras_grupo_id",
        "ix_items_lista_compras_lista",
        "ix_liquidacion_historial_creado_en",
        "ix_liquidacion_historial_liquidacion",
        "ix_liquidaciones_de_para",
        "ix_liquidaciones_grupo_id",
        "ix_listas_compras_creado_por",
        "ix_listas_compras_grupo",
        "ix_listas_compras_grupo_estado",
        "ix_miembros_grupo_usuario_id",
        "ix_movements_account_date",
        "ix_movements_account_id",
        "ix_movements_categoria_propia",
        "ix_movements_destination_account_id",
        "ix_movements_destination_date",
        "ix_movements_installment_purchase_id",
        "ix_movements_reporte",
        "ix_movements_reporte",
        "ix_movements_reporte",
        "ix_notificaciones_usuario",
        "ix_notificaciones_usuario_no_leidas",
        "ix_novedades_estado_fecha",
        "ix_pagos_recurrentes_account_id",
        "ix_pagos_recurrentes_categoria_propia",
        "ix_pagos_recurrentes_user_id",
        "ix_participaciones_gasto_usuario_id",
        "ix_prestamos_creado_por",
        "ix_prestamos_grupo",
        "ix_prestamos_grupo_estado",
        "ix_prestamos_liquidado_por",
        "ix_prestamos_prestamista_id",
        "ix_prestamos_prestatario_id",
        "ix_presupuestos_categoria_id",
        "ix_presupuestos_categoria_propia",
        "ix_presupuestos_grupo_periodo",
        "ix_proy_gastos_grupo_categoria",
        "ix_proy_gastos_grupo_fecha",
        "ix_proy_gastos_grupo_pagador",
        "ix_proy_liquidaciones_grupo_estado",
        "ix_rendimientos_inversion_grupo_id",
        "ix_rendimientos_inversion_inversion",
        "ix_rendimientos_inversion_registrado_por",
        "ix_sesiones_refresco_expires",
        "ix_sesiones_refresco_family",
        "ix_sesiones_refresco_user",
        "ix_solicitudes_gasto_gasto_id",
        "ix_solicitudes_soporte_creada",
        "ix_solicitudes_soporte_pendientes",
        "ix_solicitudes_soporte_solicitante",
        "ix_solicitudes_soporte_usuario",
        "ix_tokens_cuenta_expires",
        "ix_tokens_cuenta_user",
    ]);
});

void test("los índices únicos de las migraciones son los veinticinco del contrato", () => {
    const created = files
        .flatMap((file) =>
            [
                ...readFileSync(join(migrationsDir, file), "utf8").matchAll(
                    /CREATE UNIQUE INDEX "([a-z_]+)" ON "([a-z_]+)" \(([^)]*\)?)\)/g,
                ),
            ].map((match) => `${match[1]} ${match[2]}`),
        )
        .sort();
    assert.deepEqual(created, [
        "uq_categorias_gasto_nombre categorias_gasto",
        "uq_categorias_propias_grupo_base categorias_propias",
        "uq_categorias_propias_grupo_nombre categorias_propias",
        "uq_categorias_propias_usuario_base categorias_propias",
        "uq_categorias_propias_usuario_nombre categorias_propias",
        "uq_cobros_deuda_hogar_clave cobros_deuda_hogar",
        "uq_cobros_deuda_personal_clave cobros_deuda_personal",
        "uq_contactos_usuario_correo contactos",
        "uq_contactos_usuario_nombre_activo contactos",
        "uq_deudas_hogar_clave deudas_hogar",
        "uq_deudas_hogar_gasto_deudor deudas_hogar",
        "uq_deudas_personales_clave deudas_personales",
        "uq_deudas_personales_compra_contacto deudas_personales",
        "uq_deudas_personales_prestamo deudas_personales",
        "uq_movements_cobro_deuda_personal movements",
        "uq_movements_installment_number movements",
        "uq_movements_recurring_occurrence movements",
        "uq_notificaciones_corte_usuario notificaciones",
        "uq_notificaciones_deuda_hogar_origen notificaciones",
        "uq_notificaciones_novedad notificaciones",
        "uq_notificaciones_recordatorio notificaciones",
        "uq_participaciones_gasto_gasto_usuario participaciones_gasto",
        "uq_sesiones_refresco_parent sesiones_refresco",
        "uq_solicitudes_soporte_abierta solicitudes_soporte",
        "ux_gastos_grupo_folio gastos",
    ]);
});

void test("la lista de índices de expresión coincide con las migraciones que los crean", () => {
    const sources = files.map((file) => readFileSync(join(migrationsDir, file), "utf8"));
    assert.deepEqual(
        EXPRESSION_INDEXES.map((index) => index.name),
        [
            "uq_categorias_gasto_nombre",
            "uq_categorias_propias_usuario_nombre",
            "uq_categorias_propias_grupo_nombre",
            "ix_notificaciones_usuario",
            "ix_gastos_reporte",
            "ix_movements_reporte",
            "ix_movements_destination_date",
            "uq_notificaciones_corte_usuario",
            "ix_accounts_credit_cut_off",
            "uq_movements_installment_number",
            "ix_installment_purchases_next_charge",
        ],
    );
    for (const index of EXPRESSION_INDEXES) {
        assert.equal(sources.filter((source) => source.includes(index.createSql)).length, 1, index.name);
        assert.match(index.createSql, new RegExp(`ON "${index.table}"`));
    }
    assert.deepEqual(
        EXPRESSION_INDEXES.filter((index) => index.kind === "ordering").map((index) => index.name),
        ["ix_notificaciones_usuario"],
    );
    assert.match(
        EXPRESSION_INDEXES.find((index) => index.name === "ix_notificaciones_usuario")?.createSql ?? "",
        /"creado_en" DESC, "seq" DESC/,
    );
    assert.deepEqual(
        EXPRESSION_INDEXES.filter((index) => index.kind === "partial").map((index) => index.name),
        [
            "ix_gastos_reporte",
            "ix_movements_reporte",
            "ix_movements_destination_date",
            "uq_notificaciones_corte_usuario",
            "ix_accounts_credit_cut_off",
            "uq_movements_installment_number",
            "ix_installment_purchases_next_charge",
        ],
    );
});

void test("los constraints de las migraciones usan los prefijos pk_, fk_, uq_ y ck_", () => {
    for (const file of files) {
        const source = readFileSync(join(migrationsDir, file), "utf8");
        const names = [...source.matchAll(/CONSTRAINT "([a-z_]+)"/g)].map((match) => match[1]);
        for (const name of names) assert.match(name, /^(pk|fk|uq|ck)_/, `${file}: ${name}`);
    }
});
