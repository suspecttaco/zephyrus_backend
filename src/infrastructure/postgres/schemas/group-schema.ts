import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface GroupRow {
    id: string;
    seq?: string;
    nombre: string;
    descripcion: string | null;
    creado_por: string;
    creado_en: Date;
    actualizado_en: Date;
    eliminado_en: Date | null;
}

export const groupSchema = new EntitySchema<GroupRow>({
    name: "grupos_hogar",
    tableName: "grupos_hogar",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_grupos_hogar" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        nombre: { type: "text" },
        descripcion: { type: "text", nullable: true },
        creado_por: { type: "uuid" },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
        eliminado_en: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [restrictForeignKey("fk_grupos_hogar_creador", "creado_por", "users")],
    indices: [{ name: "ix_grupos_hogar_creado_por", columns: ["creado_por"] }],
    checks: [
        { name: "ck_grupos_hogar_nombre", expression: `btrim("nombre") <> ''` },
        {
            name: "ck_grupos_hogar_descripcion",
            expression: `"descripcion" IS NULL OR btrim("descripcion") <> ''`,
        },
        {
            name: "ck_grupos_hogar_eliminacion",
            expression: `"eliminado_en" IS NULL OR "eliminado_en" >= "creado_en"`,
        },
    ],
});
