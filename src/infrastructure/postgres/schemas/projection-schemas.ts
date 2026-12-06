import { EntitySchema } from "typeorm";
import { SettlementStatus } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { sqlStringList } from "./sql-literals.js";

export interface ProjectedExpenseRow {
    gasto_id: string;
    grupo_id: string;
    categoria_id: string;
    pagado_por: string;
    monto_centavos: number;
    fecha: Date;
    eliminado: boolean;
    ultima_seq: string;
}

export interface ProjectedSettlementRow {
    liquidacion_id: string;
    grupo_id: string;
    de_usuario_id: string;
    a_usuario_id: string;
    monto_centavos: number;
    estado: string;
    eliminado: boolean;
    ultima_seq: string;
}

export interface ProjectionCheckpointRow {
    nombre: string;
    ultima_seq: string;
    actualizado_en: Date;
}

// Sin claves foráneas a propósito: la proyección es derivada y reconstruible, y sobrevive al borrado de hogares y usuarios.
export const projectedExpenseSchema = new EntitySchema<ProjectedExpenseRow>({
    name: "proy_gastos",
    tableName: "proy_gastos",
    columns: {
        gasto_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_proy_gastos" },
        grupo_id: { type: "uuid" },
        categoria_id: { type: "uuid" },
        pagado_por: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        fecha: { type: "timestamptz" },
        eliminado: { type: "boolean" },
        ultima_seq: { type: "bigint" },
    },
    indices: [
        { name: "ix_proy_gastos_grupo_categoria", columns: ["grupo_id", "categoria_id"], where: `NOT "eliminado"` },
        { name: "ix_proy_gastos_grupo_pagador", columns: ["grupo_id", "pagado_por"], where: `NOT "eliminado"` },
        { name: "ix_proy_gastos_grupo_fecha", columns: ["grupo_id", "fecha"], where: `NOT "eliminado"` },
    ],
    checks: [
        { name: "ck_proy_gastos_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_proy_gastos_seq", expression: `"ultima_seq" > 0` },
    ],
});

export const projectedSettlementSchema = new EntitySchema<ProjectedSettlementRow>({
    name: "proy_liquidaciones",
    tableName: "proy_liquidaciones",
    columns: {
        liquidacion_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_proy_liquidaciones" },
        grupo_id: { type: "uuid" },
        de_usuario_id: { type: "uuid" },
        a_usuario_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        estado: { type: "text" },
        eliminado: { type: "boolean" },
        ultima_seq: { type: "bigint" },
    },
    indices: [
        { name: "ix_proy_liquidaciones_grupo_estado", columns: ["grupo_id", "estado"], where: `NOT "eliminado"` },
    ],
    checks: [
        { name: "ck_proy_liquidaciones_monto", expression: `"monto_centavos" > 0` },
        {
            name: "ck_proy_liquidaciones_estado",
            expression: `"estado" IN (${sqlStringList(Object.values(SettlementStatus))})`,
        },
        { name: "ck_proy_liquidaciones_seq", expression: `"ultima_seq" > 0` },
    ],
});

export const projectionCheckpointSchema = new EntitySchema<ProjectionCheckpointRow>({
    name: "proyecciones_checkpoint",
    tableName: "proyecciones_checkpoint",
    columns: {
        nombre: { type: "text", primary: true, primaryKeyConstraintName: "pk_proyecciones_checkpoint" },
        ultima_seq: { type: "bigint" },
        actualizado_en: { type: "timestamptz" },
    },
    checks: [{ name: "ck_proyecciones_checkpoint_seq", expression: `"ultima_seq" >= 0` }],
});
