import { z } from "zod";
import { RELEASE_NOTE_TEXT_MAX_LENGTH } from "../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import { atLeastOneField, civilDateField, pageShape } from "./entity-fields.js";
import { hasForbiddenControl } from "./feedback-schemas.js";
import { orderField } from "./search-fields.js";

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
    date: civilDateField,
    text: textField,
    announce: z.boolean().optional(),
});

export const updateReleaseNoteSchema = atLeastOneField(
    z.strictObject({
        date: civilDateField.optional(),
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
