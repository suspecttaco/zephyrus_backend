import { EntitySchema } from "typeorm";
import { DisputeResolution, HouseholdDebtStatus } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface HouseholdDebtRow {
    id: string;
    grupo_id: string;
    gasto_id: string;
    acreedor_id: string;
    deudor_id: string;
    creado_por: string;
    concepto: string;
    notas: string | null;
    monto_centavos: number;
    cobrado_centavos: number;
    estado: string;
    disputa_motivo: string | null;
    disputada_en: Date | null;
    disputa_resolucion: string | null;
    clave_idempotencia: string | null;
    huella: string | null;
    liquidada_en: Date | null;
    cancelada_en: Date | null;
    fecha_vencimiento: string | null;
    creado_en: Date;
    actualizado_en: Date;
}

export const householdDebtSchema = new EntitySchema<HouseholdDebtRow>({
    name: "deudas_hogar",
    tableName: "deudas_hogar",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_deudas_hogar" },
        grupo_id: { type: "uuid" },
        gasto_id: { type: "uuid" },
        acreedor_id: { type: "uuid" },
        deudor_id: { type: "uuid" },
        creado_por: { type: "uuid" },
        concepto: { type: "text" },
        notas: { type: "text", nullable: true },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        cobrado_centavos: { type: "bigint", transformer: centsTransformer },
        estado: { type: "text" },
        disputa_motivo: { type: "text", nullable: true },
        disputada_en: { type: "timestamptz", nullable: true },
        disputa_resolucion: { type: "text", nullable: true },
        clave_idempotencia: { type: "text", nullable: true },
        huella: { type: "text", nullable: true },
        liquidada_en: { type: "timestamptz", nullable: true },
        cancelada_en: { type: "timestamptz", nullable: true },
        fecha_vencimiento: { type: "date", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_deudas_hogar_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_deudas_hogar_gasto", "gasto_id", "gastos"),
        restrictForeignKey("fk_deudas_hogar_acreedor", "acreedor_id", "users"),
        restrictForeignKey("fk_deudas_hogar_deudor", "deudor_id", "users"),
        restrictForeignKey("fk_deudas_hogar_creador", "creado_por", "users"),
    ],
    indices: [
        { name: "ix_deudas_hogar_grupo_estado", columns: ["grupo_id", "estado"] },
        { name: "ix_deudas_hogar_deudor", columns: ["deudor_id"] },
        { name: "ix_deudas_hogar_acreedor", columns: ["acreedor_id"] },
        { name: "ix_deudas_hogar_gasto", columns: ["gasto_id"] },
        { name: "ix_deudas_hogar_creador", columns: ["creado_por"] },
        {
            name: "uq_deudas_hogar_gasto_deudor",
            columns: ["gasto_id", "deudor_id"],
            unique: true,
            where: `"estado" <> 'CANCELLED'`,
        },
        {
            name: "uq_deudas_hogar_clave",
            columns: ["creado_por", "clave_idempotencia"],
            unique: true,
            where: `"clave_idempotencia" IS NOT NULL`,
        },
    ],
    checks: [
        {
            name: "ck_deudas_hogar_estado",
            expression: `"estado" IN (${sqlStringList(Object.values(HouseholdDebtStatus))})`,
        },
        {
            name: "ck_deudas_hogar_resolucion",
            expression: `"disputa_resolucion" IS NULL OR "disputa_resolucion" IN (${sqlStringList(Object.values(DisputeResolution))})`,
        },
        { name: "ck_deudas_hogar_monto", expression: `"monto_centavos" > 0` },
        {
            name: "ck_deudas_hogar_cobrado",
            expression: `"cobrado_centavos" >= 0 AND "cobrado_centavos" <= "monto_centavos"`,
        },
        { name: "ck_deudas_hogar_partes", expression: `"acreedor_id" <> "deudor_id"` },
        {
            name: "ck_deudas_hogar_liquidada",
            expression: `("estado" = 'SETTLED') = ("liquidada_en" IS NOT NULL) AND ("estado" = 'SETTLED') = ("cobrado_centavos" = "monto_centavos")`,
        },
        { name: "ck_deudas_hogar_cancelada", expression: `("estado" = 'CANCELLED') = ("cancelada_en" IS NOT NULL)` },
        {
            name: "ck_deudas_hogar_disputa",
            expression: `("estado" = 'DISPUTED') = COALESCE("disputa_resolucion" = 'OPEN', false) AND ("disputa_resolucion" IS NULL) = ("disputa_motivo" IS NULL) AND ("disputa_resolucion" IS NULL) = ("disputada_en" IS NULL) AND ("estado" <> 'CANCELLED' OR "disputa_resolucion" IS NULL)`,
        },
        { name: "ck_deudas_hogar_concepto", expression: `char_length(btrim("concepto")) BETWEEN 1 AND 200` },
        { name: "ck_deudas_hogar_notas", expression: `"notas" IS NULL OR char_length("notas") BETWEEN 1 AND 500` },
        {
            name: "ck_deudas_hogar_motivo",
            expression: `"disputa_motivo" IS NULL OR char_length(btrim("disputa_motivo")) BETWEEN 1 AND 500`,
        },
    ],
});
