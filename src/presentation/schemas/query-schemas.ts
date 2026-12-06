import { z } from "zod";
import { orderField } from "./search-fields.js";

export const DEFAULT_PAGE = 1;
export const MAX_PAGE = 10000;
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
const MAX_INTEGER_DIGITS = 15;

export const emptyQuerySchema = z.strictObject({});

// Sin z.coerce: aceptaría "", " 5 ", "1e3" o "0x10".
export function queryInteger(bounds: { min: number; max: number }): z.ZodType<number> {
    return z
        .string()
        .max(MAX_INTEGER_DIGITS)
        .regex(/^\d+$/)
        .transform(Number)
        .pipe(z.number().int().min(bounds.min).max(bounds.max));
}

export function listQuerySchema<const S extends readonly [string, ...string[]]>(options: {
    sortable: S;
    defaultSortBy: S[number];
}) {
    return z.object({
        page: queryInteger({ min: 1, max: MAX_PAGE }).default(DEFAULT_PAGE),
        limit: queryInteger({ min: 1, max: MAX_LIMIT }).default(DEFAULT_LIMIT),
        sortBy: z.enum(options.sortable).default(options.defaultSortBy),
        order: orderField.default("desc"),
    });
}
