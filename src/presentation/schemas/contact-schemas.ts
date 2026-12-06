import { z } from "zod";
import { CONTACT_EMAIL_MAX_LENGTH, CONTACT_NAME_MAX_LENGTH } from "../../domain/entities/contact.js";
import { atLeastOneField, pageShape } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const CONTACT_SORTABLE = ["name", "createdAt"] as const;
export const CONTACT_STATES = ["ACTIVE", "ARCHIVED"] as const;
export const CONTACT_SEARCH_MAX_LENGTH = 100;

const nameField = z.string().trim().min(1).max(CONTACT_NAME_MAX_LENGTH);
const emailField = z.string().trim().max(CONTACT_EMAIL_MAX_LENGTH).pipe(z.email());

export const createContactSchema = z.strictObject({
    name: nameField,
    email: emailField.nullable().optional(),
});

// null quita el correo; ausente lo deja como está.
export const updateContactSchema = atLeastOneField(
    z.strictObject({
        name: nameField.optional(),
        email: emailField.nullable().optional(),
    }),
);

export const contactStateSchema = z.strictObject({});

export const contactListQuerySchema = z.strictObject({
    ...pageShape,
    estado: z.enum(CONTACT_STATES).default("ACTIVE"),
    buscar: z.string().trim().min(1).max(CONTACT_SEARCH_MAX_LENGTH).optional(),
    ...sortFields(CONTACT_SORTABLE, { sortBy: "name", order: "asc" }),
});

export type CreateContactInput = z.output<typeof createContactSchema>;
export type UpdateContactInput = z.output<typeof updateContactSchema>;
