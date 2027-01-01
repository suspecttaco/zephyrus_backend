import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface ReleaseNoteRow {
    id: string;
    fecha: string;
    texto: string;
    estado: string;
    avisar: boolean;
    created_at: Date;
    updated_at: Date;
    primera_publicacion_at: Date | null;
}

export interface ReleaseNoteSeenRow {
    usuario_id: string;
    vista_hasta: Date;
}

export const releaseNoteSchema = new EntitySchema<ReleaseNoteRow>({
    name: "novedades",
    tableName: "novedades",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_novedades" },
        fecha: { type: "date" },
        texto: { type: "varchar", length: 4000 },
        estado: { type: "varchar", length: 10 },
        avisar: { type: "boolean" },
        created_at: { type: "timestamptz" },
        updated_at: { type: "timestamptz" },
        primera_publicacion_at: { type: "timestamptz", nullable: true },
    },
    uniques: [{ name: "uq_novedades_fecha", columns: ["fecha"] }],
    indices: [{ name: "ix_novedades_estado_fecha", columns: ["estado", "fecha"] }],
    checks: [
        { name: "ck_novedades_estado", expression: `"estado" IN ('DRAFT', 'PUBLISHED')` },
        {
            name: "ck_novedades_publicada",
            expression: `"estado" <> 'PUBLISHED' OR "primera_publicacion_at" IS NOT NULL`,
        },
    ],
});

export const releaseNoteSeenSchema = new EntitySchema<ReleaseNoteSeenRow>({
    name: "novedades_vistas",
    tableName: "novedades_vistas",
    columns: {
        usuario_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_novedades_vistas" },
        vista_hasta: { type: "timestamptz" },
    },
    foreignKeys: [restrictForeignKey("fk_novedades_vistas_usuario", "usuario_id", "users")],
});
