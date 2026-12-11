import { EntitySchema } from "typeorm";
import { RefreshRevocationReason } from "../../../domain/entities/refresh-session.js";
import { sqlStringList } from "./sql-literals.js";

export interface RefreshSessionRow {
    id: string;
    family_id: string;
    user_id: string;
    token_hash: string;
    created_at: Date;
    expires_at: Date;
    family_started_at: Date;
    used_at: Date | null;
    parent_id: string | null;
    revoked_at: Date | null;
    revoked_reason: string | null;
    access_token_id: string;
    access_expires_at: Date;
}

export const refreshSessionSchema = new EntitySchema<RefreshSessionRow>({
    name: "sesiones_refresco",
    tableName: "sesiones_refresco",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_sesiones_refresco" },
        family_id: { type: "uuid" },
        user_id: { type: "uuid" },
        token_hash: { type: "char", length: 64 },
        created_at: { type: "timestamptz" },
        expires_at: { type: "timestamptz" },
        family_started_at: { type: "timestamptz" },
        used_at: { type: "timestamptz", nullable: true },
        parent_id: { type: "uuid", nullable: true },
        revoked_at: { type: "timestamptz", nullable: true },
        revoked_reason: { type: "text", nullable: true },
        access_token_id: { type: "uuid" },
        access_expires_at: { type: "timestamptz" },
    },
    uniques: [{ name: "uq_sesiones_refresco_hash", columns: ["token_hash"] }],
    foreignKeys: [
        {
            name: "fk_sesiones_refresco_user",
            target: "users",
            columnNames: ["user_id"],
            referencedColumnNames: ["id"],
            onDelete: "CASCADE",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_sesiones_refresco_parent",
            target: "sesiones_refresco",
            columnNames: ["parent_id"],
            referencedColumnNames: ["id"],
            onDelete: "SET NULL",
            onUpdate: "NO ACTION",
        },
    ],
    indices: [
        { name: "ix_sesiones_refresco_user", columns: ["user_id"] },
        { name: "ix_sesiones_refresco_family", columns: ["family_id"] },
        { name: "ix_sesiones_refresco_expires", columns: ["expires_at"] },
        {
            name: "uq_sesiones_refresco_parent",
            columns: ["parent_id"],
            unique: true,
            where: `"parent_id" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_sesiones_refresco_hash", expression: `"token_hash" ~ '^[0-9a-f]{64}$'` },
        {
            name: "ck_sesiones_refresco_reason",
            expression: `"revoked_reason" IS NULL OR "revoked_reason" IN (${sqlStringList(Object.values(RefreshRevocationReason))})`,
        },
        { name: "ck_sesiones_refresco_revoked", expression: `("revoked_at" IS NULL) = ("revoked_reason" IS NULL)` },
        {
            name: "ck_sesiones_refresco_expiry",
            expression: `"expires_at" > "created_at" AND "expires_at" <= "family_started_at" + interval '366 days'`,
        },
    ],
});
