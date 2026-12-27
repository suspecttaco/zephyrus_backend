import { EntitySchema } from "typeorm";
import { UserRole } from "../../../domain/enums.js";
import { sqlStringList } from "./sql-literals.js";

export interface UserRow {
    id: string;
    seq?: string;
    email: string;
    password_hash: string | null;
    name: string;
    role: string;
    created_at: Date;
    email_verified_at: Date | null;
    credentials_changed_at: Date | null;
    deleted_at: Date | null;
    google_subject: string | null;
    google_email: string | null;
    google_linked_at: Date | null;
}

export const userSchema = new EntitySchema<UserRow>({
    name: "users",
    tableName: "users",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_users" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        email: { type: "text" },
        password_hash: { type: "text", nullable: true },
        name: { type: "text" },
        role: { type: "text", default: UserRole.MEMBER },
        created_at: { type: "timestamptz" },
        email_verified_at: { type: "timestamptz", nullable: true },
        credentials_changed_at: { type: "timestamptz", nullable: true },
        deleted_at: { type: "timestamptz", nullable: true },
        google_subject: { type: "text", nullable: true },
        google_email: { type: "text", nullable: true },
        google_linked_at: { type: "timestamptz", nullable: true },
    },
    uniques: [
        { name: "uq_users_email", columns: ["email"] },
        { name: "uq_users_google_subject", columns: ["google_subject"] },
    ],
    checks: [
        { name: "ck_users_email_normalized", expression: `"email" = lower("email")` },
        {
            name: "ck_users_google",
            expression: `num_nulls("google_subject", "google_email", "google_linked_at") IN (0, 3)`,
        },
        { name: "ck_users_role", expression: `"role" IN (${sqlStringList(Object.values(UserRole))})` },
    ],
});
