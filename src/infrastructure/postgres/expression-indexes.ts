export interface ExpressionIndex {
    name: string;
    table: string;
    createSql: string;
    // "expression": indexa una expresión; "ordering": indexa columnas con un orden descendente; "partial": índice
    // parcial o con INCLUDE.
    kind: "expression" | "ordering" | "partial";
}

// Un EntitySchema no puede declarar un índice sobre una expresión, con columnas en orden descendente, parcial ni con
// INCLUDE: la migración lo crea y la deriva de esquema lo ignora por nombre.
export const EXPRESSION_INDEXES: readonly ExpressionIndex[] = [
    {
        name: "uq_categorias_gasto_nombre",
        table: "categorias_gasto",
        kind: "expression",
        createSql: `CREATE UNIQUE INDEX "uq_categorias_gasto_nombre" ON "categorias_gasto" (lower("nombre"))`,
    },
    {
        name: "uq_categorias_propias_usuario_nombre",
        table: "categorias_propias",
        kind: "expression",
        createSql: `CREATE UNIQUE INDEX "uq_categorias_propias_usuario_nombre" ON "categorias_propias" ("usuario_id", lower("nombre")) WHERE "usuario_id" IS NOT NULL`,
    },
    {
        name: "uq_categorias_propias_grupo_nombre",
        table: "categorias_propias",
        kind: "expression",
        createSql: `CREATE UNIQUE INDEX "uq_categorias_propias_grupo_nombre" ON "categorias_propias" ("grupo_id", lower("nombre")) WHERE "grupo_id" IS NOT NULL`,
    },
    {
        name: "ix_notificaciones_usuario",
        table: "notificaciones",
        kind: "ordering",
        createSql: `CREATE INDEX "ix_notificaciones_usuario" ON "notificaciones" ("usuario_id", "creado_en" DESC, "seq" DESC)`,
    },
    {
        name: "ix_gastos_reporte",
        table: "gastos",
        kind: "partial",
        createSql: `CREATE INDEX "ix_gastos_reporte" ON "gastos" ("grupo_id", "fecha") INCLUDE ("id", "categoria_id", "categoria_propia_id", "pagado_por", "monto_centavos") WHERE "eliminado_en" IS NULL`,
    },
    {
        name: "ix_movements_reporte",
        table: "movements",
        kind: "partial",
        createSql: `CREATE INDEX "ix_movements_reporte" ON "movements" ("account_id", "date") INCLUDE ("category", "categoria_propia_id", "amount_cents") WHERE "type" = 'EXPENSE'`,
    },
    {
        name: "ix_movements_destination_date",
        table: "movements",
        kind: "partial",
        createSql: `CREATE INDEX "ix_movements_destination_date" ON "movements" ("destination_account_id", "date") WHERE "destination_account_id" IS NOT NULL`,
    },
    {
        name: "uq_notificaciones_corte_usuario",
        table: "notificaciones",
        kind: "partial",
        createSql: `CREATE UNIQUE INDEX "uq_notificaciones_corte_usuario" ON "notificaciones" ("cuenta_id", "fecha_corte", "usuario_id") WHERE "cuenta_id" IS NOT NULL`,
    },
    {
        name: "ix_accounts_credit_cut_off",
        table: "accounts",
        kind: "partial",
        createSql: `CREATE INDEX "ix_accounts_credit_cut_off" ON "accounts" ("id") WHERE "type" = 'CREDIT' AND "cut_off_day" IS NOT NULL`,
    },
    {
        name: "uq_movements_installment_number",
        table: "movements",
        kind: "partial",
        createSql: `CREATE UNIQUE INDEX "uq_movements_installment_number" ON "movements" ("installment_purchase_id", "installment_number") WHERE "installment_number" IS NOT NULL`,
    },
    {
        name: "ix_installment_purchases_next_charge",
        table: "installment_purchases",
        kind: "partial",
        createSql: `CREATE INDEX "ix_installment_purchases_next_charge" ON "installment_purchases" ("next_charge_date") WHERE "active"`,
    },
];
