import { EntitySchema } from "typeorm";
import { restrictForeignKey } from "./foreign-key.js";

export interface FeedbackRow {
    id: string;
    usuario_id: string;
    tipo: string;
    mensaje: string;
    pantalla: string | null;
    version_app: string | null;
    navegador: string | null;
    pantalla_ancho: number | null;
    pantalla_alto: number | null;
    estado: string;
    created_at: Date;
    estado_cambiado_at: Date | null;
}

export const feedbackSchema = new EntitySchema<FeedbackRow>({
    name: "comentarios_usuario",
    tableName: "comentarios_usuario",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_comentarios_usuario" },
        usuario_id: { type: "uuid" },
        tipo: { type: "varchar", length: 10 },
        mensaje: { type: "varchar", length: 2000 },
        pantalla: { type: "varchar", length: 200, nullable: true },
        version_app: { type: "varchar", length: 20, nullable: true },
        navegador: { type: "varchar", length: 300, nullable: true },
        pantalla_ancho: { type: "integer", nullable: true },
        pantalla_alto: { type: "integer", nullable: true },
        estado: { type: "varchar", length: 10 },
        created_at: { type: "timestamptz" },
        estado_cambiado_at: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [restrictForeignKey("fk_comentarios_usuario_usuario", "usuario_id", "users")],
    indices: [
        { name: "ix_comentarios_usuario_estado", columns: ["estado", "created_at", "id"] },
        { name: "ix_comentarios_usuario_usuario", columns: ["usuario_id"] },
    ],
    checks: [
        { name: "ck_comentarios_usuario_tipo", expression: `"tipo" IN ('BUG', 'IDEA', 'OTHER')` },
        { name: "ck_comentarios_usuario_estado", expression: `"estado" IN ('NEW', 'READ', 'RESOLVED')` },
    ],
});
