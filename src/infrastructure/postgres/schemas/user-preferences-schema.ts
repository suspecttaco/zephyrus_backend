import { EntitySchema } from "typeorm";

export interface UserPreferencesRow {
    user_id: string;
    preferences: Record<string, unknown>;
    updated_at: Date;
}

// El CHECK no enumera claves ni valores: añadir una preferencia es código, no migración.
export const userPreferencesSchema = new EntitySchema<UserPreferencesRow>({
    name: "preferencias_usuario",
    tableName: "preferencias_usuario",
    columns: {
        user_id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_preferencias_usuario" },
        preferences: { type: "jsonb" },
        updated_at: { type: "timestamptz" },
    },
    foreignKeys: [
        {
            name: "fk_preferencias_usuario_user",
            target: "users",
            columnNames: ["user_id"],
            referencedColumnNames: ["id"],
            onDelete: "CASCADE",
            onUpdate: "NO ACTION",
        },
    ],
    checks: [
        { name: "ck_preferencias_usuario_objeto", expression: `jsonb_typeof("preferences") = 'object'` },
        { name: "ck_preferencias_usuario_tamano", expression: `octet_length("preferences"::text) <= 2048` },
    ],
});
