import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface ExpenseRequestRow {
    usuario_id: string;
    clave: string;
    huella: string;
    gasto_id: string;
    creado_en: Date;
}

export const expenseRequestSchema = new EntitySchema<ExpenseRequestRow>({
    name: "solicitudes_gasto",
    tableName: "solicitudes_gasto",
    columns: {
        usuario_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_solicitudes_gasto" },
        clave: { type: "text", primary: true, primaryKeyConstraintName: "pk_solicitudes_gasto" },
        huella: { type: "text" },
        gasto_id: { type: "uuid" },
        creado_en: { type: "timestamptz" },
    },
    indices: [{ name: "ix_solicitudes_gasto_gasto_id", columns: ["gasto_id"] }],
    foreignKeys: [
        restrictForeignKey("fk_solicitudes_gasto_usuario", "usuario_id", "users"),
        restrictForeignKey("fk_solicitudes_gasto_gasto", "gasto_id", "gastos"),
    ],
});
