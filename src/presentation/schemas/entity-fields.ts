import { z } from "zod";
import { isPersonalCategoryKey } from "../../domain/category-list.js";
import { normalizeId } from "../../domain/identifiers.js";
import { parseCivilIso, type CivilDate } from "../../domain/civil-date.js";
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, MAX_PAGE, queryInteger } from "./query-schemas.js";

export const NAME_MAX_LENGTH = 200;
export const TEXT_MAX_LENGTH = 1000;
export const MAX_SPLIT_ENTRIES = 200;

export const uuidField = z.uuid().transform((value) => value.toLowerCase());

// Código predeterminado o uuid de una categoría propia; que exista y sea del solicitante lo decide el caso de uso.
export const personalCategoryField = z
    .string()
    .transform(normalizeId)
    .refine(isPersonalCategoryKey, { params: { reason: "personal_category" } });

export const nameField = z.string().trim().min(1).max(NAME_MAX_LENGTH);

export const EMAIL_MAX_LENGTH = 254;

export const emailField = z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH).pipe(z.email());

export const textField = z.string().trim().min(1).max(TEXT_MAX_LENGTH);

export const amountField = z.int().min(1).max(Number.MAX_SAFE_INTEGER);

export const dateField = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const civilDateField = z.iso.date().transform((value): CivilDate => {
    const parsed = parseCivilIso(value);
    if (parsed === null) throw new Error("z.iso.date accepted a date parseCivilIso rejects");
    return parsed;
});

export const pageShape = {
    page: queryInteger({ min: 1, max: MAX_PAGE }).default(DEFAULT_PAGE),
    limit: queryInteger({ min: 1, max: MAX_LIMIT }).default(DEFAULT_LIMIT),
};

// Un PATCH vacío no cambia nada: se rechaza en lugar de responder 200 sin efecto.
export function atLeastOneField<S extends z.ZodObject>(schema: S) {
    return schema.refine((value) => Object.keys(value).length > 0, { params: { reason: "at_least_one_field" } });
}
