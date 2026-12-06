import { z } from "zod";
import { GroupRole } from "../../domain/enums.js";
import { atLeastOneField, nameField, pageShape, textField, uuidField } from "./entity-fields.js";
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

export const addMemberSchema = z.strictObject({
    userId: uuidField,
    role: z.enum(GroupRole).optional(),
});

export const updateMemberSchema = z.strictObject({ role: z.enum(GroupRole) });

export const ledgerQuerySchema = z.strictObject({ ...pageShape });
