import { z } from "zod";
import { parseCivilIso } from "../../domain/civil-date.js";
import { RELEASE_NOTE_TEXT_MAX_LENGTH } from "../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import { atLeastOneField, pageShape } from "./entity-fields.js";
import { hasForbiddenControl } from "./feedback-schemas.js";
import { orderField } from "./search-fields.js";

// z.iso.date admite el año 0, que ni el calendario del dominio ni PostgreSQL tienen.
const dateField = z.iso.date().transform((value, context) => {
    const parsed = parseCivilIso(value);
    if (parsed) return parsed;
    context.addIssue({ code: "custom", message: "Invalid date" });
    return z.NEVER;
});

// Se normaliza antes de medir: la longitud es la del texto que se guarda.
const textField = z
    .string()
    .transform((value) => value.replace(/\r\n/g, "\n").trim())
    .pipe(
        z
            .string()
            .min(1)
            .max(RELEASE_NOTE_TEXT_MAX_LENGTH)
            .refine((value) => !hasForbiddenControl(value), { params: { reason: "control_characters" } }),
    );

export const createReleaseNoteSchema = z.strictObject({
    date: dateField,
    text: textField,
    announce: z.boolean().optional(),
});

export const updateReleaseNoteSchema = atLeastOneField(
    z.strictObject({
        date: dateField.optional(),
        text: textField.optional(),
        announce: z.boolean().optional(),
        status: z.enum(ReleaseNoteStatus).optional(),
    }),
);

export const releaseNotesSeenSchema = z.strictObject({
    through: z.iso.datetime().transform((value) => new Date(value)),
});

export const releaseNoteListQuerySchema = z.strictObject({
    ...pageShape,
    order: orderField.default("desc"),
});

export const managedReleaseNoteListQuerySchema = z.strictObject({
    ...pageShape,
    order: orderField.default("desc"),
    estado: z.enum(ReleaseNoteStatus).optional(),
});
