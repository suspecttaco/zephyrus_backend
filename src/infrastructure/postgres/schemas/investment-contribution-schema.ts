import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface InvestmentContributionRow {
    id: string;
    seq?: string;
    inversion_id: string;
    grupo_id: string;
    usuario_id: string;
    monto_centavos: number;
    creado_en: Date;
}

// Sin columna de cuenta ni de movimiento: el grupo no debe poder inferir cuentas personales del aportante.
export const investmentContributionSchema = new EntitySchema<InvestmentContributionRow>({
    name: "aportes_inversion",
    tableName: "aportes_inversion",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_aportes_inversion" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        inversion_id: { type: "uuid" },
        grupo_id: { type: "uuid" },
        usuario_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_aportes_inversion_inversion", "inversion_id", "inversiones"),
        restrictForeignKey("fk_aportes_inversion_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_aportes_inversion_usuario", "usuario_id", "users"),
    ],
    indices: [
        { name: "ix_aportes_inversion_inversion", columns: ["inversion_id", "seq"] },
        { name: "ix_aportes_inversion_grupo_id", columns: ["grupo_id"] },
        { name: "ix_aportes_inversion_usuario_id", columns: ["usuario_id"] },
    ],
    checks: [{ name: "ck_aportes_inversion_monto", expression: `"monto_centavos" > 0` }],
});
