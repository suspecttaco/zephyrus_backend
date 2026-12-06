import { EntitySchema } from "typeorm";
import { SettlementStatus } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface SettlementRow {
    id: string;
    seq?: string;
    grupo_id: string;
    de_usuario_id: string;
    para_usuario_id: string;
    monto_centavos: number;
    estado: string;
    notas: string | null;
    pagado_en: Date | null;
    verificado_en: Date | null;
    creado_en: Date;
    actualizado_en: Date;
    eliminado_en: Date | null;
}

export const settlementSchema = new EntitySchema<SettlementRow>({
    name: "liquidaciones",
    tableName: "liquidaciones",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_liquidaciones" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        de_usuario_id: { type: "uuid" },
        para_usuario_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        estado: { type: "text", default: SettlementStatus.CALCULATED_PENDING },
        notas: { type: "text", nullable: true },
        pagado_en: { type: "timestamptz", nullable: true },
        verificado_en: { type: "timestamptz", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
        eliminado_en: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [
        restrictForeignKey("fk_liquidaciones_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_liquidaciones_de_usuario", "de_usuario_id", "users"),
        restrictForeignKey("fk_liquidaciones_para_usuario", "para_usuario_id", "users"),
    ],
    indices: [
        { name: "ix_liquidaciones_de_para", columns: ["de_usuario_id", "para_usuario_id"] },
        { name: "ix_liquidaciones_grupo_id", columns: ["grupo_id"] },
    ],
    checks: [
        {
            name: "ck_liquidaciones_estado",
            expression: `"estado" IN (${sqlStringList(Object.values(SettlementStatus))})`,
        },
        { name: "ck_liquidaciones_monto", expression: `"monto_centavos" > 0` },
        { name: "ck_liquidaciones_partes", expression: `"de_usuario_id" <> "para_usuario_id"` },
        {
            name: "ck_liquidaciones_verificacion",
            expression: `"verificado_en" IS NULL OR "pagado_en" IS NOT NULL`,
        },
        { name: "ck_liquidaciones_notas", expression: `"notas" IS NULL OR btrim("notas") <> ''` },
        { name: "ck_liquidaciones_eliminacion", expression: `"eliminado_en" IS NULL OR "eliminado_en" >= "creado_en"` },
    ],
});
