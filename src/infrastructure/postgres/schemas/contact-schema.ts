import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface ContactRow {
    id: string;
    usuario_id: string;
    nombre: string;
    nombre_normalizado: string;
    correo: string | null;
    archivado_en: Date | null;
    creado_en: Date;
    actualizado_en: Date;
}

export const contactSchema = new EntitySchema<ContactRow>({
    name: "contactos",
    tableName: "contactos",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_contactos" },
        usuario_id: { type: "uuid" },
        nombre: { type: "text" },
        nombre_normalizado: { type: "text" },
        correo: { type: "text", nullable: true },
        archivado_en: { type: "timestamptz", nullable: true },
        creado_en: { type: "timestamptz" },
        actualizado_en: { type: "timestamptz" },
    },
    foreignKeys: [restrictForeignKey("fk_contactos_usuario", "usuario_id", "users")],
    indices: [
        { name: "ix_contactos_usuario", columns: ["usuario_id"] },
        {
            name: "uq_contactos_usuario_correo",
            columns: ["usuario_id", "correo"],
            unique: true,
            where: `"correo" IS NOT NULL`,
        },
        {
            name: "uq_contactos_usuario_nombre_activo",
            columns: ["usuario_id", "nombre_normalizado"],
            unique: true,
            where: `"archivado_en" IS NULL`,
        },
    ],
    checks: [
        { name: "ck_contactos_nombre", expression: `char_length(btrim("nombre")) BETWEEN 1 AND 100` },
        { name: "ck_contactos_nombre_normalizado", expression: `char_length("nombre_normalizado") BETWEEN 1 AND 100` },
        {
            name: "ck_contactos_correo",
            expression: `"correo" IS NULL OR ("correo" = lower(btrim("correo")) AND char_length("correo") BETWEEN 3 AND 254)`,
        },
        { name: "ck_contactos_archivado", expression: `"archivado_en" IS NULL OR "archivado_en" >= "creado_en"` },
    ],
});
