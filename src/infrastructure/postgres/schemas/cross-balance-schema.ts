import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface CrossBalanceRow {
    grupo_id: string;
    usuario_a_id: string;
    usuario_b_id: string;
    monto_centavos: number;
    actualizado_en: Date;
}

export const crossBalanceSchema = new EntitySchema<CrossBalanceRow>({
    name: "saldos_cruzados",
    tableName: "saldos_cruzados",
    columns: {
        grupo_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_saldos_cruzados" },
        usuario_a_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_saldos_cruzados" },
        usuario_b_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_saldos_cruzados" },
        monto_centavos: { type: "bigint", default: 0, transformer: centsTransformer },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_saldos_cruzados_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_saldos_cruzados_usuario_a", "usuario_a_id", "users"),
        restrictForeignKey("fk_saldos_cruzados_usuario_b", "usuario_b_id", "users"),
    ],
    checks: [{ name: "ck_saldos_cruzados_orden", expression: `"usuario_a_id" < "usuario_b_id"` }],
});
