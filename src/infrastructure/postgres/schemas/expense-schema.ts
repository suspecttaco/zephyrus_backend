import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface ExpenseRow {
    id: string;
    seq?: string;
    grupo_id: string;
    folio: number;
    pagado_por: string;
    categoria_id: string;
    categoria_propia_id: string | null;
    lista_compras_id: string | null;
    descripcion: string;
    notas: string | null;
    monto_centavos: number;
    fecha: Date;
    creado_en: Date;
    actualizado_en: Date;
    eliminado_en: Date | null;
}

export const expenseSchema = new EntitySchema<ExpenseRow>({
    name: "gastos",
    tableName: "gastos",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_gastos" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        folio: { type: "integer" },
        pagado_por: { type: "uuid" },
        categoria_id: { type: "uuid" },
        categoria_propia_id: { type: "uuid", nullable: true },
        lista_compras_id: { type: "uuid", nullable: true },
        descripcion: { type: "text" },
        notas: { type: "text", nullable: true },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        fecha: { type: "timestamptz" },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
        eliminado_en: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [
        restrictForeignKey("fk_gastos_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_gastos_pagador", "pagado_por", "users"),
        restrictForeignKey("fk_gastos_categoria", "categoria_id", "categorias_gasto"),
        restrictForeignKey("fk_gastos_lista_compras", "lista_compras_id", "listas_compras"),
        restrictForeignKey("fk_gastos_categoria_propia", "categoria_propia_id", "categorias_propias"),
    ],
    indices: [
        { name: "ux_gastos_grupo_folio", columns: ["grupo_id", "folio"], unique: true },
        { name: "ix_gastos_grupo_fecha", columns: ["grupo_id", "fecha"] },
        { name: "ix_gastos_categoria_id", columns: ["categoria_id"] },
        { name: "ix_gastos_pagado_por", columns: ["pagado_por"] },
        { name: "ix_gastos_lista_compras", columns: ["lista_compras_id"], where: `"lista_compras_id" IS NOT NULL` },
        {
            name: "ix_gastos_categoria_propia",
            columns: ["categoria_propia_id"],
            where: `"categoria_propia_id" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_gastos_folio", expression: `"folio" >= 1` },
        { name: "ck_gastos_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_gastos_descripcion", expression: `btrim("descripcion") <> ''` },
        { name: "ck_gastos_notas", expression: `"notas" IS NULL OR btrim("notas") <> ''` },
        { name: "ck_gastos_eliminacion", expression: `"eliminado_en" IS NULL OR "eliminado_en" >= "creado_en"` },
    ],
});
