import { EntitySchema } from "typeorm";
import { PersonalDebtCancelReason, PersonalDebtOrigin, PersonalDebtStatus } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface PersonalDebtRow {
    id: string;
    acreedor_id: string;
    contacto_id: string;
    concepto: string;
    monto_centavos: number;
    cobrado_centavos: number;
    estado: string;
    origen: string;
    movimiento_id: string | null;
    compra_plazos_id: string | null;
    cuenta_acreedor_id: string;
    fecha: Date;
    cuotas_total: number | null;
    cuotas_cargadas: number | null;
    cuotas_adelantadas: number | null;
    cancelacion_motivo: string | null;
    cobrado_antes_cancelar_centavos: number | null;
    clave_idempotencia: string | null;
    huella: string | null;
    liquidada_en: Date | null;
    cancelada_en: Date | null;
    fecha_vencimiento: string | null;
    creado_en: Date;
    actualizado_en: Date;
}

export const personalDebtSchema = new EntitySchema<PersonalDebtRow>({
    name: "deudas_personales",
    tableName: "deudas_personales",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_deudas_personales" },
        acreedor_id: { type: "uuid" },
        contacto_id: { type: "uuid" },
        concepto: { type: "text" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        cobrado_centavos: { type: "bigint", transformer: centsTransformer },
        estado: { type: "text" },
        origen: { type: "text" },
        movimiento_id: { type: "uuid", nullable: true },
        compra_plazos_id: { type: "uuid", nullable: true },
        cuenta_acreedor_id: { type: "uuid" },
        fecha: { type: "timestamptz" },
        cuotas_total: { type: "integer", nullable: true },
        cuotas_cargadas: { type: "integer", nullable: true },
        cuotas_adelantadas: { type: "integer", nullable: true },
        cancelacion_motivo: { type: "text", nullable: true },
        cobrado_antes_cancelar_centavos: { type: "bigint", nullable: true, transformer: centsTransformer },
        clave_idempotencia: { type: "text", nullable: true },
        huella: { type: "text", nullable: true },
        liquidada_en: { type: "timestamptz", nullable: true },
        cancelada_en: { type: "timestamptz", nullable: true },
        fecha_vencimiento: { type: "date", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_deudas_personales_acreedor", "acreedor_id", "users"),
        restrictForeignKey("fk_deudas_personales_contacto", "contacto_id", "contactos"),
        restrictForeignKey("fk_deudas_personales_movimiento", "movimiento_id", "movements"),
        restrictForeignKey("fk_deudas_personales_compra", "compra_plazos_id", "installment_purchases"),
        restrictForeignKey("fk_deudas_personales_cuenta", "cuenta_acreedor_id", "accounts"),
    ],
    indices: [
        { name: "ix_deudas_personales_acreedor_estado", columns: ["acreedor_id", "estado"] },
        { name: "ix_deudas_personales_contacto", columns: ["contacto_id"] },
        { name: "ix_deudas_personales_movimiento", columns: ["movimiento_id"] },
        { name: "ix_deudas_personales_compra", columns: ["compra_plazos_id"] },
        { name: "ix_deudas_personales_cuenta", columns: ["cuenta_acreedor_id"] },
        {
            name: "uq_deudas_personales_clave",
            columns: ["acreedor_id", "clave_idempotencia"],
            unique: true,
            where: `"clave_idempotencia" IS NOT NULL`,
        },
        {
            name: "uq_deudas_personales_compra_contacto",
            columns: ["contacto_id", "compra_plazos_id"],
            unique: true,
            where: `"estado" <> 'CANCELLED' AND "compra_plazos_id" IS NOT NULL`,
        },
        {
            name: "uq_deudas_personales_prestamo",
            columns: ["movimiento_id"],
            unique: true,
            where: `"origen" = 'CASH_LOAN'`,
        },
    ],
    checks: [
        {
            name: "ck_deudas_personales_estado",
            expression: `"estado" IN (${sqlStringList(Object.values(PersonalDebtStatus))})`,
        },
        {
            name: "ck_deudas_personales_origen",
            expression: `"origen" IN (${sqlStringList(Object.values(PersonalDebtOrigin))})`,
        },
        {
            name: "ck_deudas_personales_motivo",
            expression: `"cancelacion_motivo" IS NULL OR "cancelacion_motivo" IN (${sqlStringList(Object.values(PersonalDebtCancelReason))})`,
        },
        { name: "ck_deudas_personales_monto", expression: `"monto_centavos" > 0` },
        {
            name: "ck_deudas_personales_cobrado",
            expression: `"cobrado_centavos" >= 0 AND "cobrado_centavos" <= "monto_centavos"`,
        },
        {
            name: "ck_deudas_personales_liquidada",
            expression: `("estado" = 'SETTLED') = ("liquidada_en" IS NOT NULL) AND ("estado" <> 'SETTLED' OR "cobrado_centavos" = "monto_centavos")`,
        },
        {
            name: "ck_deudas_personales_cancelada",
            expression: `("estado" = 'CANCELLED') = ("cancelada_en" IS NOT NULL)`,
        },
        {
            name: "ck_deudas_personales_origen_exclusivo",
            expression: `CASE WHEN "origen" = 'INSTALLMENT_PURCHASE' THEN "compra_plazos_id" IS NOT NULL AND "movimiento_id" IS NULL ELSE "movimiento_id" IS NOT NULL AND "compra_plazos_id" IS NULL END`,
        },
        {
            name: "ck_deudas_personales_cuotas",
            expression: `CASE WHEN "origen" = 'INSTALLMENT_PURCHASE' THEN "cuotas_total" BETWEEN 1 AND 120 AND "cuotas_cargadas" >= 0 AND "cuotas_adelantadas" >= 0 AND "cuotas_cargadas" + "cuotas_adelantadas" <= "cuotas_total" ELSE "cuotas_total" IS NULL AND "cuotas_cargadas" IS NULL AND "cuotas_adelantadas" IS NULL END`,
        },
        { name: "ck_deudas_personales_concepto", expression: `char_length(btrim("concepto")) BETWEEN 1 AND 200` },
    ],
});
