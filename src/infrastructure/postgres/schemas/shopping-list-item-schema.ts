import { EntitySchema } from "typeorm";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";

export interface ShoppingListItemRow {
    id: string;
    seq?: string;
    lista_id: string;
    grupo_id: string;
    agregado_por: string;
    nombre: string;
    cantidad: number;
    precio_estimado_centavos: number | null;
    comprado_por: string | null;
    precio_compra_centavos: number | null;
    comprado_en: Date | null;
    creado_en: Date;
    actualizado_en: Date;
}

export const shoppingListItemSchema = new EntitySchema<ShoppingListItemRow>({
    name: "items_lista_compras",
    tableName: "items_lista_compras",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_items_lista_compras" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        lista_id: { type: "uuid" },
        grupo_id: { type: "uuid" },
        agregado_por: { type: "uuid" },
        nombre: { type: "text" },
        cantidad: { type: "integer" },
        precio_estimado_centavos: { type: "bigint", nullable: true, transformer: centsTransformer },
        comprado_por: { type: "uuid", nullable: true },
        precio_compra_centavos: { type: "bigint", nullable: true, transformer: centsTransformer },
        comprado_en: { type: "timestamptz", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_items_lista_compras_lista", "lista_id", "listas_compras"),
        restrictForeignKey("fk_items_lista_compras_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_items_lista_compras_agregador", "agregado_por", "users"),
        restrictForeignKey("fk_items_lista_compras_comprador", "comprado_por", "users"),
    ],
    indices: [
        { name: "ix_items_lista_compras_lista", columns: ["lista_id", "seq"] },
        { name: "ix_items_lista_compras_grupo_id", columns: ["grupo_id"] },
        { name: "ix_items_lista_compras_agregado_por", columns: ["agregado_por"] },
        { name: "ix_items_lista_compras_comprado_por", columns: ["comprado_por"], where: `"comprado_por" IS NOT NULL` },
    ],
    checks: [
        { name: "ck_items_lista_compras_nombre", expression: `char_length(btrim("nombre")) BETWEEN 1 AND 120` },
        { name: "ck_items_lista_compras_cantidad", expression: `"cantidad" BETWEEN 1 AND 9999` },
        {
            name: "ck_items_lista_compras_precio_estimado",
            expression: `"precio_estimado_centavos" IS NULL OR "precio_estimado_centavos" > 0`,
        },
        {
            name: "ck_items_lista_compras_precio_compra",
            expression: `"precio_compra_centavos" IS NULL OR "precio_compra_centavos" > 0`,
        },
        {
            name: "ck_items_lista_compras_compra",
            expression: `("comprado_por" IS NULL) = ("precio_compra_centavos" IS NULL) AND ("comprado_por" IS NULL) = ("comprado_en" IS NULL)`,
        },
    ],
});
