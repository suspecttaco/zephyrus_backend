import { EntitySchema } from "typeorm";
import { INVITATION_ROLES } from "../../../domain/entities/household-invitation.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface HouseholdInvitationRow {
    id: string;
    grupo_id: string;
    creada_por: string;
    rol: string;
    codigo_hash: string;
    creada_en: Date;
    expira_en: Date;
    usada_en: Date | null;
    usada_por: string | null;
    revocada_en: Date | null;
}

export const householdInvitationSchema = new EntitySchema<HouseholdInvitationRow>({
    name: "invitaciones_hogar",
    tableName: "invitaciones_hogar",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_invitaciones_hogar" },
        grupo_id: { type: "uuid" },
        creada_por: { type: "uuid" },
        rol: { type: "text" },
        codigo_hash: { type: "char", length: 64 },
        creada_en: { type: "timestamptz" },
        expira_en: { type: "timestamptz" },
        usada_en: { type: "timestamptz", nullable: true },
        usada_por: { type: "uuid", nullable: true },
        revocada_en: { type: "timestamptz", nullable: true },
    },
    foreignKeys: [
        restrictForeignKey("fk_invitaciones_hogar_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_invitaciones_hogar_creador", "creada_por", "users"),
        restrictForeignKey("fk_invitaciones_hogar_usuario", "usada_por", "users"),
    ],
    uniques: [{ name: "uq_invitaciones_hogar_codigo", columns: ["codigo_hash"] }],
    indices: [
        { name: "ix_invitaciones_hogar_grupo", columns: ["grupo_id"] },
        { name: "ix_invitaciones_hogar_expira", columns: ["expira_en"] },
    ],
    checks: [{ name: "ck_invitaciones_hogar_rol", expression: `"rol" IN (${sqlStringList([...INVITATION_ROLES])})` }],
});
