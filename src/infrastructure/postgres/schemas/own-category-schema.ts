import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface OwnCategoryRow {
    id: string;
    seq?: string;
    usuario_id: string | null;
    grupo_id: string | null;
    base: string | null;
    nombre: string | null;
    archivada_en: Date | null;
    creado_en: Date;
    actualizado_en: Date;
}

// La unicidad por lower(nombre) es un índice de expresión: ver expression-indexes.ts.
export const ownCategorySchema = new EntitySchema<OwnCategoryRow>({
    name: "categorias_propias",
    tableName: "categorias_propias",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_categorias_propias" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        usuario_id: { type: "uuid", nullable: true },
        grupo_id: { type: "uuid", nullable: true },
        base: { type: "text", nullable: true },
        nombre: { type: "text", nullable: true },
        archivada_en: { type: "timestamptz", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_categorias_propias_usuario", "usuario_id", "users"),
        restrictForeignKey("fk_categorias_propias_grupo", "grupo_id", "grupos_hogar"),
    ],
    indices: [
        {
            name: "uq_categorias_propias_usuario_base",
            columns: ["usuario_id", "base"],
            unique: true,
            where: `"usuario_id" IS NOT NULL AND "base" IS NOT NULL`,
        },
        {
            name: "uq_categorias_propias_grupo_base",
            columns: ["grupo_id", "base"],
            unique: true,
            where: `"grupo_id" IS NOT NULL AND "base" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_categorias_propias_ambito", expression: `num_nonnulls("usuario_id", "grupo_id") = 1` },
        { name: "ck_categorias_propias_contenido", expression: `"base" IS NOT NULL OR "nombre" IS NOT NULL` },
        { name: "ck_categorias_propias_nombre", expression: `"nombre" IS NULL OR btrim("nombre") <> \x27\x27` },
    ],
});
