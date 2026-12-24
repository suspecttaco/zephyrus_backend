import { z } from "zod";
import { GroupRole } from "../../domain/enums.js";
import { atLeastOneField, emailField, nameField, pageShape, textField, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const GROUP_SORTABLE = ["id", "name", "createdAt", "updatedAt"] as const;

export const groupListQuerySchema = z.strictObject({
    ...pageShape,
    ...sortFields(GROUP_SORTABLE, { sortBy: "createdAt", order: "asc" }),
});

export const createGroupSchema = z.strictObject({
    name: nameField,
    description: textField.nullable().optional(),
});

export const updateGroupSchema = atLeastOneField(
    z.strictObject({ name: nameField.optional(), description: textField.nullable().optional() }),
);

const memberRoleField = z.enum(GroupRole).optional();

export const addMemberByIdSchema = z.strictObject({ userId: uuidField, role: memberRoleField });

export const addMemberByEmailSchema = z.strictObject({ email: emailField, role: memberRoleField });

// Un solo objeto en lugar de una unión para que los errores nombren el campo; el documento publica las dos variantes.
export const addMemberSchema = z
    .strictObject({ userId: uuidField.optional(), email: emailField.optional(), role: memberRoleField })
    .refine((value) => (value.userId === undefined) !== (value.email === undefined), {
        params: { reason: "user_id_or_email" },
    });

export const updateMemberSchema = z.strictObject({ role: z.enum(GroupRole) });

export const ledgerQuerySchema = z.strictObject({ ...pageShape });
