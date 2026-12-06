import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface LoanRow {
    id: string;
    seq?: string;
    grupo_id: string;
    prestamista_id: string;
    prestatario_id: string;
    creado_por: string;
    monto_centavos: number;
    saldo_centavos: number;
    descripcion: string;
    estado: string;
    fecha: Date;
    liquidado_en: Date | null;
    liquidado_por: string | null;
    creado_en: Date;
    actualizado_en: Date;
}

export const LOAN_LIQUIDATION_CHECK = `("estado" = 'ACTIVE' AND "saldo_centavos" > 0 AND "liquidado_en" IS NULL AND "liquidado_por" IS NULL) OR ("estado" = 'PAID' AND "saldo_centavos" = 0 AND "liquidado_en" IS NOT NULL AND "liquidado_por" IS NOT NULL)`;

export const loanSchema = new EntitySchema<LoanRow>({
    name: "prestamos",
    tableName: "prestamos",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_prestamos" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        prestamista_id: { type: "uuid" },
        prestatario_id: { type: "uuid" },
        creado_por: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        saldo_centavos: { type: "bigint", transformer: centsTransformer },
        descripcion: { type: "text" },
        estado: { type: "text" },
        fecha: { type: "timestamptz" },
        liquidado_en: { type: "timestamptz", nullable: true },
        liquidado_por: { type: "uuid", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_prestamos_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_prestamos_prestamista", "prestamista_id", "users"),
        restrictForeignKey("fk_prestamos_prestatario", "prestatario_id", "users"),
        restrictForeignKey("fk_prestamos_creador", "creado_por", "users"),
        restrictForeignKey("fk_prestamos_liquidador", "liquidado_por", "users"),
    ],
    indices: [
        { name: "ix_prestamos_grupo", columns: ["grupo_id", "seq"] },
        { name: "ix_prestamos_grupo_estado", columns: ["grupo_id", "estado"] },
        { name: "ix_prestamos_prestamista_id", columns: ["prestamista_id"] },
        { name: "ix_prestamos_prestatario_id", columns: ["prestatario_id"] },
        { name: "ix_prestamos_creado_por", columns: ["creado_por"] },
        { name: "ix_prestamos_liquidado_por", columns: ["liquidado_por"] },
    ],
    checks: [
        { name: "ck_prestamos_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_prestamos_partes", expression: `"prestamista_id" <> "prestatario_id"` },
        {
            name: "ck_prestamos_saldo",
            expression: `"saldo_centavos" >= 0 AND "saldo_centavos" <= "monto_centavos"`,
        },
        { name: "ck_prestamos_estado", expression: `"estado" IN ('ACTIVE', 'PAID')` },
        { name: "ck_prestamos_liquidacion", expression: LOAN_LIQUIDATION_CHECK },
        { name: "ck_prestamos_descripcion", expression: `char_length(btrim("descripcion")) BETWEEN 1 AND 1000` },
    ],
});
