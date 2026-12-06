import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface LoanPaymentRow {
    id: string;
    seq?: string;
    prestamo_id: string;
    grupo_id: string;
    pagado_por: string;
    monto_centavos: number;
    saldo_posterior_centavos: number;
    creado_en: Date;
}

export const loanPaymentSchema = new EntitySchema<LoanPaymentRow>({
    name: "abonos_prestamo",
    tableName: "abonos_prestamo",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_abonos_prestamo" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        prestamo_id: { type: "uuid" },
        grupo_id: { type: "uuid" },
        pagado_por: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        saldo_posterior_centavos: { type: "bigint", transformer: centsTransformer },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_abonos_prestamo_prestamo", "prestamo_id", "prestamos"),
        restrictForeignKey("fk_abonos_prestamo_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_abonos_prestamo_pagador", "pagado_por", "users"),
    ],
    indices: [
        { name: "ix_abonos_prestamo_prestamo", columns: ["prestamo_id", "seq"] },
        { name: "ix_abonos_prestamo_grupo_id", columns: ["grupo_id"] },
        { name: "ix_abonos_prestamo_pagado_por", columns: ["pagado_por"] },
    ],
    checks: [
        { name: "ck_abonos_prestamo_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_abonos_prestamo_saldo", expression: `"saldo_posterior_centavos" >= 0` },
    ],
});
