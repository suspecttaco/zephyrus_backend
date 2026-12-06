import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface InvestmentReturnRow {
    id: string;
    seq?: string;
    inversion_id: string;
    grupo_id: string;
    registrado_por: string;
    monto_centavos: number;
    descripcion: string | null;
    creado_en: Date;
}

export const investmentReturnSchema = new EntitySchema<InvestmentReturnRow>({
    name: "rendimientos_inversion",
    tableName: "rendimientos_inversion",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_rendimientos_inversion" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        inversion_id: { type: "uuid" },
        grupo_id: { type: "uuid" },
        registrado_por: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        descripcion: { type: "text", nullable: true },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_rendimientos_inversion_inversion", "inversion_id", "inversiones"),
        restrictForeignKey("fk_rendimientos_inversion_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_rendimientos_inversion_registrador", "registrado_por", "users"),
    ],
    indices: [
        { name: "ix_rendimientos_inversion_inversion", columns: ["inversion_id", "seq"] },
        { name: "ix_rendimientos_inversion_grupo_id", columns: ["grupo_id"] },
        { name: "ix_rendimientos_inversion_registrado_por", columns: ["registrado_por"] },
    ],
    checks: [
        { name: "ck_rendimientos_inversion_monto", expression: `"monto_centavos" <> 0` },
        {
            name: "ck_rendimientos_inversion_descripcion",
            expression: `"descripcion" IS NULL OR char_length(btrim("descripcion")) BETWEEN 1 AND 500`,
        },
    ],
});
