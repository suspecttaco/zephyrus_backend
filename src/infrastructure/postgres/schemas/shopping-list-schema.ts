import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface ShoppingListRow {
    id: string;
    seq?: string;
    grupo_id: string;
    creado_por: string;
    nombre: string;
    estado: string;
    creado_en: Date;
    actualizado_en: Date;
}

export const shoppingListSchema = new EntitySchema<ShoppingListRow>({
    name: "listas_compras",
    tableName: "listas_compras",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_listas_compras" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        grupo_id: { type: "uuid" },
        creado_por: { type: "uuid" },
        nombre: { type: "text" },
        estado: { type: "text" },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_listas_compras_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_listas_compras_creador", "creado_por", "users"),
    ],
    indices: [
        { name: "ix_listas_compras_grupo", columns: ["grupo_id", "seq"] },
        { name: "ix_listas_compras_grupo_estado", columns: ["grupo_id", "estado"] },
        { name: "ix_listas_compras_creado_por", columns: ["creado_por"] },
    ],
    checks: [
        { name: "ck_listas_compras_nombre", expression: `char_length(btrim("nombre")) BETWEEN 1 AND 120` },
        { name: "ck_listas_compras_estado", expression: `"estado" IN ('OPEN', 'PURCHASED', 'CANCELLED')` },
    ],
});
