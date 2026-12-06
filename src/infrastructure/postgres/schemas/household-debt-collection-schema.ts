import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface HouseholdDebtCollectionRow {
    id: string;
    deuda_id: string;
    grupo_id: string;
    monto_centavos: number;
    restante_despues_centavos: number;
    cobrado_por: string;
    clave_idempotencia: string | null;
    huella: string | null;
    creado_en: Date;
}

export const householdDebtCollectionSchema = new EntitySchema<HouseholdDebtCollectionRow>({
    name: "cobros_deuda_hogar",
    tableName: "cobros_deuda_hogar",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_cobros_deuda_hogar" },
        deuda_id: { type: "uuid" },
        grupo_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        restante_despues_centavos: { type: "bigint", transformer: centsTransformer },
        cobrado_por: { type: "uuid" },
        clave_idempotencia: { type: "text", nullable: true },
        huella: { type: "text", nullable: true },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_cobros_deuda_hogar_deuda", "deuda_id", "deudas_hogar"),
        restrictForeignKey("fk_cobros_deuda_hogar_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_cobros_deuda_hogar_cobrador", "cobrado_por", "users"),
    ],
    indices: [
        { name: "ix_cobros_deuda_hogar_deuda", columns: ["deuda_id", "creado_en", "id"] },
        { name: "ix_cobros_deuda_hogar_grupo", columns: ["grupo_id"] },
        { name: "ix_cobros_deuda_hogar_cobrador", columns: ["cobrado_por"] },
        {
            name: "uq_cobros_deuda_hogar_clave",
            columns: ["deuda_id", "cobrado_por", "clave_idempotencia"],
            unique: true,
            where: `"clave_idempotencia" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_cobros_deuda_hogar_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_cobros_deuda_hogar_restante", expression: `"restante_despues_centavos" >= 0` },
    ],
});
