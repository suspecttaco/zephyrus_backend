import { test } from "node:test";
import assert from "node:assert/strict";
import type { EntitySchema } from "typeorm";
import { AccountType, GroupRole, MovementCategory, MovementType, SettlementStatus } from "../src/domain/enums.js";
import { DataIntegrityError, PersistenceError } from "../src/domain/errors.js";
import { buildDataSourceOptions, createDataSource } from "../src/infrastructure/postgres/data-source.js";
import {
    accountSchema,
    entitySchemas,
    expenseSchema,
    groupMembershipSchema,
    movementSchema,
    settlementSchema,
} from "../src/infrastructure/postgres/schemas/index.js";
import { expectedTables } from "./contracts/schema-contract.js";
import { centsTransformer } from "../src/infrastructure/postgres/value-transformers.js";

const config = {
    driver: "postgres",
    databaseUrl: "postgres://u:p@127.0.0.1:1/db",
    poolMax: 7,
    connectTimeoutMs: 2500,
    applicationName: "zephyrus-api",
} as const;

void test("el DataSource de producción no ejecuta DDL ni registra consultas", () => {
    const options = buildDataSourceOptions(config);
    assert.equal(options.synchronize, false);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.dropSchema, false);
    assert.equal(options.logging, false);
    assert.equal(options.applicationName, "zephyrus-api");
    assert.equal(options.poolSize, 7);
    assert.equal(options.connectTimeoutMS, 2500);
    assert.equal(options.url, config.databaseUrl);
});

void test("createDataSource solo construye, no conecta", () => {
    const dataSource = createDataSource(config);
    assert.equal(dataSource.isInitialized, false);
});

for (const table of expectedTables) {
    void test(`el EntitySchema de ${table.table} sigue el contrato de esquema`, () => {
        const options = table.schema.options;
        assert.equal(options.tableName, table.table);

        const columns = options.columns as Record<
            string,
            { type: string; nullable?: boolean; primary?: boolean; primaryKeyConstraintName?: string }
        >;
        assert.deepEqual(Object.keys(columns).sort(), Object.keys(table.columns).sort());
        for (const [name, wanted] of Object.entries(table.columns)) {
            assert.equal(columns[name].type, wanted.type, `${table.table}.${name} type`);
            assert.equal(columns[name].nullable ?? false, wanted.nullable, `${table.table}.${name} nullable`);
        }
        for (const column of table.pkColumns ?? ["id"]) {
            const key = columns[column] as { primary?: boolean; primaryKeyConstraintName?: string };
            assert.equal(key.primary, true, `${table.table}.${column} primary`);
            assert.equal(key.primaryKeyConstraintName, table.pk, `${table.table}.${column} pk name`);
        }

        if ("seq" in table.columns) {
            const seq = columns.seq as Record<string, unknown>;
            assert.equal(seq.generated, "increment");
            assert.equal(seq.select, false);
            assert.equal(seq.insert, false);
            assert.equal(seq.update, false);
        }

        assert.deepEqual(
            (options.uniques ?? []).map((unique) => unique.name),
            table.uniques,
        );
        assert.deepEqual(
            (options.indices ?? []).map((index) => index.name),
            table.indices,
        );
        assert.deepEqual(
            (options.checks ?? []).map((check) => check.name),
            table.checks,
        );

        const foreignKeys = options.foreignKeys ?? [];
        assert.deepEqual(foreignKeys.map((fk) => fk.name).sort(), Object.keys(table.foreignKeys).sort());
        for (const fk of foreignKeys) {
            const wanted = table.foreignKeys[fk.name ?? ""];
            assert.deepEqual(fk.columnNames, [wanted.column]);
            assert.equal(fk.target, wanted.target);
            assert.deepEqual(fk.referencedColumnNames, ["id"]);
            assert.equal(fk.onDelete, "RESTRICT");
            assert.equal(fk.onUpdate, "NO ACTION");
        }
    });
}

void test("los CHECK de enum contienen todos los valores del dominio", () => {
    const expression = (schema: EntitySchema<never>, name: string): string =>
        schema.options.checks?.find((check) => check.name === name)?.expression ?? "";
    for (const value of Object.values(AccountType)) {
        assert.match(
            expression(accountSchema as unknown as EntitySchema<never>, "ck_accounts_type"),
            new RegExp(`'${value}'`),
        );
    }
    for (const value of Object.values(MovementType)) {
        assert.match(
            expression(movementSchema as unknown as EntitySchema<never>, "ck_movements_type"),
            new RegExp(`'${value}'`),
        );
    }
    for (const value of Object.values(MovementCategory)) {
        assert.match(
            expression(movementSchema as unknown as EntitySchema<never>, "ck_movements_category"),
            new RegExp(`'${value}'`),
        );
    }
});

void test("los CHECK de grupos y liquidaciones contienen todos los valores del dominio", () => {
    const expression = (schema: EntitySchema<never>, name: string): string =>
        schema.options.checks?.find((check) => check.name === name)?.expression ?? "";
    for (const value of Object.values(GroupRole)) {
        assert.match(
            expression(groupMembershipSchema as unknown as EntitySchema<never>, "ck_miembros_grupo_rol"),
            new RegExp(`'${value}'`),
        );
    }
    for (const value of Object.values(SettlementStatus)) {
        assert.match(
            expression(settlementSchema as unknown as EntitySchema<never>, "ck_liquidaciones_estado"),
            new RegExp(`'${value}'`),
        );
    }
});

void test("los índices compuestos del plan tienen las columnas en el orden del contrato", () => {
    const indexColumns = (schema: EntitySchema<never>, name: string) =>
        schema.options.indices?.find((index) => index.name === name)?.columns;
    assert.deepEqual(indexColumns(expenseSchema as unknown as EntitySchema<never>, "ix_gastos_grupo_fecha"), [
        "grupo_id",
        "fecha",
    ]);
    assert.deepEqual(indexColumns(settlementSchema as unknown as EntitySchema<never>, "ix_liquidaciones_de_para"), [
        "de_usuario_id",
        "para_usuario_id",
    ]);
});

void test("entitySchemas registra exactamente las cuarenta y dos tablas", () => {
    assert.deepEqual(entitySchemas.map((schema) => schema.options.tableName).sort(), [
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
    ]);
});

void test("centsTransformer convierte bigint a number y valida rangos", () => {
    assert.equal(centsTransformer.from("12345"), 12345);
    assert.equal(centsTransformer.from(null), null);
    assert.equal(centsTransformer.from("-30000"), -30000);
    assert.throws(() => centsTransformer.from("9007199254740993"), PersistenceError);
    assert.throws(() => centsTransformer.from("12.5"), PersistenceError);
    assert.throws(() => centsTransformer.to(1.5), DataIntegrityError);
    assert.throws(() => centsTransformer.to(2 ** 53), DataIntegrityError);
    assert.equal(centsTransformer.to(-1), -1);
    assert.equal(centsTransformer.to(null), null);
});
