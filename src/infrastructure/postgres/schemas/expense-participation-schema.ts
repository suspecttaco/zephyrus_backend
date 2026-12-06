import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface ExpenseParticipationRow {
    id: string;
    seq?: string;
    gasto_id: string;
    usuario_id: string;
    monto_centavos: number;
    creado_en: Date;
    eliminado_en: Date | null;
}

export const expenseParticipationSchema = new EntitySchema<ExpenseParticipationRow>({
    name: "participaciones_gasto",
    tableName: "participaciones_gasto",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_participaciones_gasto" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        gasto_id: { type: "uuid" },
        usuario_id: { type: "uuid" },
        monto_centavos: { type: "bigint", transformer: centsTransformer },
        creado_en: { type: "timestamptz" },
        eliminado_en: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [
        restrictForeignKey("fk_participaciones_gasto_gasto", "gasto_id", "gastos"),
        restrictForeignKey("fk_participaciones_gasto_usuario", "usuario_id", "users"),
    ],
    indices: [
        {
            name: "uq_participaciones_gasto_gasto_usuario",
            columns: ["gasto_id", "usuario_id"],
            unique: true,
            where: `"eliminado_en" IS NULL`,
        },
        { name: "ix_participaciones_gasto_usuario_id", columns: ["usuario_id"] },
    ],
    checks: [
        { name: "ck_participaciones_gasto_monto", expression: `"monto_centavos" >= 0` },
        {
            name: "ck_participaciones_gasto_eliminacion",
            expression: `"eliminado_en" IS NULL OR "eliminado_en" >= "creado_en"`,
        },
    ],
});
