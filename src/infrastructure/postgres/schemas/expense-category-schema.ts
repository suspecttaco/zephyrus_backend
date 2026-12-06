import { EntitySchema } from "typeorm";

export interface ExpenseCategoryRow {
    id: string;
    seq?: string;
    nombre: string;
    creado_en: Date;
    actualizado_en: Date;
}

// La unicidad por lower(nombre) es un índice de expresión que un EntitySchema no puede declarar: ver expression-indexes.ts.
export const expenseCategorySchema = new EntitySchema<ExpenseCategoryRow>({
    name: "categorias_gasto",
    tableName: "categorias_gasto",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_categorias_gasto" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        nombre: { type: "text" },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    checks: [{ name: "ck_categorias_gasto_nombre", expression: `btrim("nombre") <> ''` }],
});
