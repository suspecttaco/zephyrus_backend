import { EntitySchema } from "typeorm";
import { GroupRole } from "../../../domain/enums.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface GroupMembershipRow {
    grupo_id: string;
    usuario_id: string;
    seq?: string;
    rol: string;
    unido_en: Date;
}

export const groupMembershipSchema = new EntitySchema<GroupMembershipRow>({
    name: "miembros_grupo",
    tableName: "miembros_grupo",
    columns: {
        grupo_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_miembros_grupo" },
        usuario_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_miembros_grupo" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        rol: { type: "text" },
        unido_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_miembros_grupo_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_miembros_grupo_usuario", "usuario_id", "users"),
    ],
    indices: [{ name: "ix_miembros_grupo_usuario_id", columns: ["usuario_id"] }],
    checks: [{ name: "ck_miembros_grupo_rol", expression: `"rol" IN (${sqlStringList(Object.values(GroupRole))})` }],
});
