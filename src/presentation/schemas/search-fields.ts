import { z } from "zod";
import type { MonthFilter } from "../../application/month-range.js";
import type { SortDirection } from "../../domain/repositories/pagination.js";

const MIN_YEAR = 1970;
const MAX_YEAR = 2999;
const MONTH_PATTERN = /^(?:(\d{4})-(0[1-9]|1[0-2])|(0?[1-9]|1[0-2]))$/;

export const orderField: z.ZodType<SortDirection> = z
    .enum(["ASC", "DESC", "asc", "desc"])
    .transform((value) => (value === "ASC" || value === "asc" ? "asc" : "desc"));

export function sortFields<const S extends readonly [string, ...string[]]>(
    sortable: S,
    defaults: { sortBy: S[number]; order: SortDirection },
) {
    return {
        sortBy: z.enum(sortable).default(defaults.sortBy),
        order: orderField.default(defaults.order),
    };
}

export const monthField: z.ZodType<MonthFilter> = z
    .string()
    .max(7)
    .regex(MONTH_PATTERN)
    .transform((value): MonthFilter => {
        const [year, month] = value.includes("-") ? value.split("-") : [undefined, value];
        return year === undefined ? { month: Number(month) } : { year: Number(year), month: Number(month) };
    })
    .refine((filter) => filter.year === undefined || (filter.year >= MIN_YEAR && filter.year <= MAX_YEAR));

export const pendingField: z.ZodType<boolean> = z.enum(["true", "false"]).transform((value) => value === "true");

export const booleanQueryField: z.ZodType<boolean> = z.enum(["true", "false"]).transform((value) => value === "true");

const SEARCH_TEXT_MAX_LENGTH = 100;
// NUL haría fallar a PostgreSQL con un 5xx; el resto de controles no son texto buscable.
function hasControlCharacter(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

export const searchTextField: z.ZodType<string> = z
    .string()
    .trim()
    .min(1)
    .max(SEARCH_TEXT_MAX_LENGTH)
    .refine((value) => !hasControlCharacter(value), { params: { reason: "control_characters" } });
