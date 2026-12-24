import { EntitySchema } from "typeorm";
import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { sqlStringList } from "./sql-literals.js";

export interface AccountTokenRow {
    id: string;
    user_id: string;
    purpose: string;
    token_hash: string;
    email: string;
    created_at: Date;
    expires_at: Date;
    used_at: Date | null;
    attempts: number;
}

export const accountTokenSchema = new EntitySchema<AccountTokenRow>({
    name: "tokens_cuenta",
    tableName: "tokens_cuenta",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_tokens_cuenta" },
        user_id: { type: "uuid" },
        purpose: { type: "text" },
        token_hash: { type: "char", length: 64 },
        email: { type: "text" },
        created_at: { type: "timestamptz" },
        expires_at: { type: "timestamptz" },
        used_at: { type: "timestamptz", nullable: true },
        attempts: { type: "integer", default: 0 },
    },
    uniques: [{ name: "uq_tokens_cuenta_hash", columns: ["token_hash"] }],
    foreignKeys: [
        {
            name: "fk_tokens_cuenta_user",
            target: "users",
            columnNames: ["user_id"],
            referencedColumnNames: ["id"],
            onDelete: "CASCADE",
            onUpdate: "NO ACTION",
        },
    ],
    indices: [
        { name: "ix_tokens_cuenta_user", columns: ["user_id"] },
        { name: "ix_tokens_cuenta_expires", columns: ["expires_at"] },
    ],
    checks: [
        { name: "ck_tokens_cuenta_hash", expression: `"token_hash" ~ '^[0-9a-f]{64}$'` },
        {
            name: "ck_tokens_cuenta_purpose",
            expression: `"purpose" IN (${sqlStringList(Object.values(AccountTokenPurpose))})`,
        },
    ],
});
