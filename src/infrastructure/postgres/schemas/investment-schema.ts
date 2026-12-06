import { EntitySchema } from "typeorm";
import { centsTransformer, percentTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface InvestmentRow {
    id: string;
    seq?: string;
    grupo_id: string;
    creado_por: string;
    nombre: string;
    rendimiento_esperado: number | null;
    estado: string;
    invertido_centavos: number;
    rendimiento_total_centavos: number;
    fecha: Date;
    creado_en: Date;
    actualizado_en: Date;
}

export const investmentSchema = new EntitySchema<InvestmentRow>({
    name: "inversiones",
    tableName: "inversiones",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_inversiones" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        creado_por: { type: "uuid" },
        nombre: { type: "text" },
        rendimiento_esperado: {
            type: "numeric",
            precision: 7,
            scale: 2,
            nullable: true,
            transformer: percentTransformer,
        },
        estado: { type: "text" },
        invertido_centavos: { type: "bigint", transformer: centsTransformer },
        rendimiento_total_centavos: { type: "bigint", transformer: centsTransformer },
        fecha: { type: "timestamptz" },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_inversiones_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_inversiones_creador", "creado_por", "users"),
    ],
    indices: [
        { name: "ix_inversiones_grupo", columns: ["grupo_id", "seq"] },
        { name: "ix_inversiones_grupo_estado", columns: ["grupo_id", "estado"] },
        { name: "ix_inversiones_creado_por", columns: ["creado_por"] },
    ],
    checks: [
        { name: "ck_inversiones_nombre", expression: `char_length(btrim("nombre")) BETWEEN 1 AND 120` },
        {
            name: "ck_inversiones_rendimiento_esperado",
            expression: `"rendimiento_esperado" IS NULL OR "rendimiento_esperado" BETWEEN 0 AND 1000`,
        },
        { name: "ck_inversiones_estado", expression: `"estado" IN ('ACTIVE', 'LIQUIDATED')` },
        { name: "ck_inversiones_invertido", expression: `"invertido_centavos" >= 0` },
    ],
});
