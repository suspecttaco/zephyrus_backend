import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface DebtCollectionRow {
    id: string;
    deuda_id: string;
    monto_centavos: number;
    cuenta_destino_id: string;
    nota: string | null;
    clave_idempotencia: string | null;
    huella: string | null;
    creado_en: Date;
}

export const debtCollectionSchema = new EntitySchema<DebtCollectionRow>({
    name: "cobros_deuda_personal",
    tableName: "cobros_deuda_personal",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_cobros_deuda_personal" },
        deuda_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        cuenta_destino_id: { type: "uuid" },
        nota: { type: "text", nullable: true },
        clave_idempotencia: { type: "text", nullable: true },
        huella: { type: "text", nullable: true },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_cobros_deuda_personal_deuda", "deuda_id", "deudas_personales"),
        restrictForeignKey("fk_cobros_deuda_personal_cuenta", "cuenta_destino_id", "accounts"),
    ],
    indices: [
        { name: "ix_cobros_deuda_personal_deuda", columns: ["deuda_id", "creado_en", "id"] },
        { name: "ix_cobros_deuda_personal_cuenta", columns: ["cuenta_destino_id"] },
        {
            name: "uq_cobros_deuda_personal_clave",
            columns: ["deuda_id", "clave_idempotencia"],
            unique: true,
            where: `"clave_idempotencia" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_cobros_deuda_personal_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_cobros_deuda_personal_nota", expression: `"nota" IS NULL OR char_length("nota") <= 500` },
    ],
});
