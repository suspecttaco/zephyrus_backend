import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface BudgetRow {
    id: string;
    seq?: string;
    grupo_id: string;
    categoria_id: string;
    creado_por: string;
    monto_limite_centavos: number;
    periodo_inicio: Date;
    periodo_fin: Date;
    creado_en: Date;
}

export const budgetSchema = new EntitySchema<BudgetRow>({
    name: "presupuestos",
    tableName: "presupuestos",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_presupuestos" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        categoria_id: { type: "uuid" },
        creado_por: { type: "uuid" },
        monto_limite_centavos: { type: "bigint", transformer: centsTransformer },
        periodo_inicio: { type: "timestamptz" },
        periodo_fin: { type: "timestamptz" },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_presupuestos_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_presupuestos_categoria", "categoria_id", "categorias_gasto"),
        restrictForeignKey("fk_presupuestos_creador", "creado_por", "users"),
    ],
    indices: [
        { name: "ix_presupuestos_grupo_periodo", columns: ["grupo_id", "periodo_inicio"] },
        { name: "ix_presupuestos_categoria_id", columns: ["categoria_id"] },
    ],
    checks: [
        { name: "ck_presupuestos_monto", expression: `"monto_limite_centavos" > 0` },
        { name: "ck_presupuestos_periodo", expression: `"periodo_fin" > "periodo_inicio"` },
    ],
});
