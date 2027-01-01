import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { expectedTables } from "../contracts/schema-contract.js";
import { openTestDataSource, unexpectedChanges } from "./postgres-test-support.js";

const DATA_TYPES: Record<string, string> = {
    timestamptz: "timestamp with time zone",
    char: "character",
};

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

interface ColumnRow {
    column_name: string;
    data_type: string;
    is_nullable: "YES" | "NO";
    column_default: string | null;
}

interface ConstraintRow {
    conname: string;
    contype: string;
    referenced_table: string | null;
    confdeltype: string;
    confupdtype: string;
}

async function columnsOf(table: string): Promise<ColumnRow[]> {
    return dataSource.query<ColumnRow[]>(
        `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
        [table],
    );
}

async function constraintsOf(table: string): Promise<ConstraintRow[]> {
    return dataSource.query<ConstraintRow[]>(
        `SELECT c.conname, c.contype, r.relname AS referenced_table, c.confdeltype, c.confupdtype
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         LEFT JOIN pg_class r ON r.oid = c.confrelid
         WHERE t.relname = $1 AND t.relnamespace = 'public'::regnamespace`,
        [table],
    );
}

for (const table of expectedTables) {
    void test(`${table.table} existe con las columnas, tipos y nulabilidad del contrato`, async () => {
        const columns = await columnsOf(table.table);
        assert.deepEqual(columns.map((column) => column.column_name).sort(), Object.keys(table.columns).sort());
        for (const column of columns) {
            const wanted = table.columns[column.column_name];
            assert.equal(
                column.data_type,
                DATA_TYPES[wanted.type] ?? wanted.type,
                `${table.table}.${column.column_name}`,
            );
            assert.equal(column.is_nullable === "YES", wanted.nullable, `${table.table}.${column.column_name}`);
        }
        if ("seq" in table.columns) {
            const seq = columns.find((column) => column.column_name === "seq");
            assert.match(seq?.column_default ?? "", /^nextval\(/);
        }
    });

    void test(`${table.table} no tiene columnas ni constraints de más`, async () => {
        const constraints = await constraintsOf(table.table);
        assert.equal(
            constraints.length,
            1 + table.uniques.length + table.checks.length + Object.keys(table.foreignKeys).length,
        );
    });

    void test(`${table.table} tiene los constraints e índices nombrados del contrato`, async () => {
        const constraints = await constraintsOf(table.table);
        const names = (type: string): string[] =>
            constraints
                .filter((constraint) => constraint.contype === type)
                .map((constraint) => constraint.conname)
                .sort();
        assert.deepEqual(names("p"), [table.pk]);
        const [primaryKey] = await dataSource.query<{ columns: string[] }[]>(
            `SELECT array_agg(a.attname::text ORDER BY k.ord) AS columns
             FROM pg_constraint c
             JOIN pg_class t ON t.oid = c.conrelid
             CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
             WHERE c.conname = $1 AND t.relnamespace = 'public'::regnamespace`,
            [table.pk],
        );
        assert.deepEqual(primaryKey.columns, table.pkColumns ?? ["id"]);
        assert.deepEqual(names("u"), [...table.uniques].sort());
        assert.deepEqual(names("c"), [...table.checks].sort());
        assert.deepEqual(names("f"), Object.keys(table.foreignKeys).sort());

        for (const fk of constraints.filter((constraint) => constraint.contype === "f")) {
            assert.equal(fk.referenced_table, table.foreignKeys[fk.conname].target, fk.conname);
            assert.equal(fk.confdeltype, "r", `${fk.conname} ON DELETE RESTRICT`);
            assert.equal(fk.confupdtype, "a", `${fk.conname} ON UPDATE NO ACTION`);
        }

        const indexes = await dataSource.query<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
            [table.table],
        );
        const named = indexes.map((index) => index.indexname);
        for (const index of table.indices) {
            assert.ok(named.includes(index), `${index} missing in ${named.join(", ")}`);
        }
    });
}

void test("users.role es text NOT NULL DEFAULT 'MEMBER' con ck_users_role que admite solo los tres roles del plan", async () => {
    const role = (await columnsOf("users")).find((column) => column.column_name === "role");
    assert.ok(role);
    assert.equal(role.data_type, "text");
    assert.equal(role.is_nullable, "NO");
    assert.equal(role.column_default, "'MEMBER'::text");
    const [check] = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'ck_users_role'`,
    );
    assert.match(check.definition, /role = ANY \(ARRAY\['SYSTEM_ADMIN'::text, 'MEMBER'::text, 'READER'::text\]\)/);
});

void test("el esquema migrado contiene exactamente las cuarenta y una tablas esperadas y ninguna de metadatos", async () => {
    const tables = await dataSource.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    assert.deepEqual(
        tables.map((table) => table.table_name),
        [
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
            "schema_migrations",
            "sesiones_refresco",
            "solicitudes_gasto",
            "solicitudes_soporte",
            "tokens_cuenta",
            "users",
        ],
    );
});

void test("tras migrar no quedan diferencias pendientes entre EntitySchema y la base", async () => {
    const plan = await dataSource.driver.createSchemaBuilder().log();
    assert.deepEqual(unexpectedChanges(plan), []);
});

interface IndexRow {
    indexname: string;
    indexdef: string;
}

async function indexDefinitions(table: string): Promise<Map<string, string>> {
    const rows = await dataSource.query<IndexRow[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
        [table],
    );
    return new Map(rows.map((row) => [row.indexname, row.indexdef]));
}

void test("los dos índices compuestos del plan son B-Tree y no parciales con las columnas en orden", async () => {
    assert.equal(
        (await indexDefinitions("gastos")).get("ix_gastos_grupo_fecha"),
        "CREATE INDEX ix_gastos_grupo_fecha ON public.gastos USING btree (grupo_id, fecha)",
    );
    assert.equal(
        (await indexDefinitions("liquidaciones")).get("ix_liquidaciones_de_para"),
        "CREATE INDEX ix_liquidaciones_de_para ON public.liquidaciones USING btree (de_usuario_id, para_usuario_id)",
    );
    assert.equal(
        (await indexDefinitions("presupuestos")).get("ix_presupuestos_grupo_periodo"),
        "CREATE INDEX ix_presupuestos_grupo_periodo ON public.presupuestos USING btree (grupo_id, periodo_inicio)",
    );
});

void test("los índices secundarios de clave foránea existen como B-Tree sobre su columna", async () => {
    const wanted: [string, string, string][] = [
        ["grupos_hogar", "ix_grupos_hogar_creado_por", "creado_por"],
        ["miembros_grupo", "ix_miembros_grupo_usuario_id", "usuario_id"],
        ["gastos", "ix_gastos_categoria_id", "categoria_id"],
        ["gastos", "ix_gastos_pagado_por", "pagado_por"],
        ["participaciones_gasto", "ix_participaciones_gasto_usuario_id", "usuario_id"],
        ["liquidaciones", "ix_liquidaciones_grupo_id", "grupo_id"],
        ["presupuestos", "ix_presupuestos_categoria_id", "categoria_id"],
        ["prestamos", "ix_prestamos_prestamista_id", "prestamista_id"],
        ["prestamos", "ix_prestamos_prestatario_id", "prestatario_id"],
        ["prestamos", "ix_prestamos_creado_por", "creado_por"],
        ["prestamos", "ix_prestamos_liquidado_por", "liquidado_por"],
        ["abonos_prestamo", "ix_abonos_prestamo_grupo_id", "grupo_id"],
        ["abonos_prestamo", "ix_abonos_prestamo_pagado_por", "pagado_por"],
        ["inversiones", "ix_inversiones_creado_por", "creado_por"],
        ["aportes_inversion", "ix_aportes_inversion_grupo_id", "grupo_id"],
        ["aportes_inversion", "ix_aportes_inversion_usuario_id", "usuario_id"],
        ["rendimientos_inversion", "ix_rendimientos_inversion_grupo_id", "grupo_id"],
        ["rendimientos_inversion", "ix_rendimientos_inversion_registrado_por", "registrado_por"],
        ["listas_compras", "ix_listas_compras_creado_por", "creado_por"],
        ["items_lista_compras", "ix_items_lista_compras_grupo_id", "grupo_id"],
        ["items_lista_compras", "ix_items_lista_compras_agregado_por", "agregado_por"],
        ["contactos", "ix_contactos_usuario", "usuario_id"],
        ["comentarios_usuario", "ix_comentarios_usuario_usuario", "usuario_id"],
        ["deudas_personales", "ix_deudas_personales_contacto", "contacto_id"],
        ["deudas_personales", "ix_deudas_personales_movimiento", "movimiento_id"],
        ["deudas_personales", "ix_deudas_personales_compra", "compra_plazos_id"],
        ["deudas_personales", "ix_deudas_personales_cuenta", "cuenta_acreedor_id"],
        ["cobros_deuda_personal", "ix_cobros_deuda_personal_cuenta", "cuenta_destino_id"],
        ["deudas_hogar", "ix_deudas_hogar_deudor", "deudor_id"],
        ["deudas_hogar", "ix_deudas_hogar_acreedor", "acreedor_id"],
        ["deudas_hogar", "ix_deudas_hogar_gasto", "gasto_id"],
        ["pagos_recurrentes", "ix_pagos_recurrentes_user_id", "user_id"],
        ["pagos_recurrentes", "ix_pagos_recurrentes_account_id", "account_id"],
        ["sesiones_refresco", "ix_sesiones_refresco_user", "user_id"],
        ["sesiones_refresco", "ix_sesiones_refresco_family", "family_id"],
        ["sesiones_refresco", "ix_sesiones_refresco_expires", "expires_at"],
    ];
    for (const [table, name, column] of wanted) {
        assert.equal(
            (await indexDefinitions(table)).get(name),
            `CREATE INDEX ${name} ON public.${table} USING btree (${column})`,
        );
    }
});

void test("R19: el vínculo gasto-lista es un índice parcial sobre las filas con lista", async () => {
    assert.equal(
        (await indexDefinitions("gastos")).get("ix_gastos_lista_compras"),
        "CREATE INDEX ix_gastos_lista_compras ON public.gastos USING btree (lista_compras_id) WHERE (lista_compras_id IS NOT NULL)",
    );
});

void test("la unicidad de categorías es un índice único sobre lower(nombre)", async () => {
    assert.equal(
        (await indexDefinitions("categorias_gasto")).get("uq_categorias_gasto_nombre"),
        "CREATE UNIQUE INDEX uq_categorias_gasto_nombre ON public.categorias_gasto USING btree (lower(nombre))",
    );
});

void test("la unicidad de participaciones es un índice único parcial sobre las filas activas", async () => {
    assert.equal(
        (await indexDefinitions("participaciones_gasto")).get("uq_participaciones_gasto_gasto_usuario"),
        "CREATE UNIQUE INDEX uq_participaciones_gasto_gasto_usuario ON public.participaciones_gasto USING btree (gasto_id, usuario_id) WHERE (eliminado_en IS NULL)",
    );
});

void test("el estado de la liquidación tiene el valor por defecto y el CHECK admite los cinco estados", async () => {
    const estado = (await columnsOf("liquidaciones")).find((column) => column.column_name === "estado");
    assert.equal(estado?.column_default, "'CALCULATED_PENDING'::text");
    const [check] = await dataSource.query<{ definition: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'ck_liquidaciones_estado'`,
    );
    for (const value of ["CALCULATED_PENDING", "NOTIFIED", "PAID_UNDER_REVIEW", "VERIFIED_SETTLED", "CANCELLED"]) {
        assert.ok(check.definition.includes(`'${value}'::text`), value);
    }
});

void test("la pertenencia usa la clave primaria compuesta (grupo, usuario) con restricción nombrada", async () => {
    const constraints = await constraintsOf("miembros_grupo");
    assert.deepEqual(
        constraints.filter((constraint) => constraint.contype === "p").map((constraint) => constraint.conname),
        ["pk_miembros_grupo"],
    );
});

void test("un esquema residual en la base de pruebas se elimina al abrir de nuevo", async () => {
    await dataSource.query("CREATE TABLE stray_leftover (id integer)");
    await dataSource.destroy();
    dataSource = await openTestDataSource();
    const found = await dataSource.query<unknown[]>(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stray_leftover'`,
    );
    assert.deepEqual(found, []);
});
