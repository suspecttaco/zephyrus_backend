import type { z } from "zod";
import { RequestValidationError } from "./http.js";
import type { ErrorDetail, RequestValidationSource } from "./http.js";

const MAX_DETAILS = 20;
const MAX_KEY_LENGTH = 64;
const FALLBACK_MESSAGE = "The value is invalid.";

const CUSTOM_MESSAGES: Record<string, string> = {
    password_min_bytes: "Must be at least 8 bytes long.",
    password_max_bytes: "Must be at most 72 bytes long.",
    password_letter: "Must contain at least one letter.",
    password_digit: "Must contain at least one digit.",
    personal_category: "Invalid value.",
    at_least_one_field: "At least one field is required.",
    user_id_or_email: "Provide exactly one of userId or email.",
    split_duplicate_user: "Each user may appear only once.",
    month_excludes_range: "Cannot be combined with from or to.",
    range_order: "Must be earlier than to.",
    control_characters: "Must not contain control characters.",
    reserved_domain: "This email domain is reserved.",
    range_pair: "from and to must be provided together.",
    range_too_long: "The range cannot exceed 366 days.",
    pending_excludes_status: "Cannot be combined with status.",
    weekly_pay_day: "Weekly payments use 1 (Monday) to 7 (Sunday).",
    pay_month_required: "Required for yearly payments.",
    pay_month_forbidden: "Only yearly payments take a month.",
    pay_day_invalid_for_month: "The day does not exist in that month.",
    offset_window: "The page window cannot exceed 20000 rows; narrow with from and to.",
    account_ids_distinct: "Each account may appear only once.",
    monthly_payment_mismatch: "Must equal the total amount divided by the installments, rounded up.",
};

function unit(origin: string): string {
    if (origin === "string") return "characters";
    if (origin === "array" || origin === "set") return "items";
    return "value";
}

// Zod 4 no rellena issue.input por defecto, así que se consulta el dato original solo para saber si faltaba.
function isMissing(data: unknown, path: readonly PropertyKey[]): boolean {
    let current = data;
    for (const key of path) {
        if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return true;
        current = (current as Record<PropertyKey, unknown>)[key];
    }
    return current === undefined;
}

function messageFor(issue: z.core.$ZodIssue, data: unknown): string {
    switch (issue.code) {
        case "invalid_type":
            return isMissing(data, issue.path) ? "Required." : "Invalid type.";
        case "too_small":
            return `Must be at least ${String(issue.minimum)} ${unit(issue.origin)}.`;
        case "too_big":
            return `Must be at most ${String(issue.maximum)} ${unit(issue.origin)}.`;
        case "invalid_format":
            return issue.format === "email" ? "Must be a valid email address." : "Invalid format.";
        case "invalid_value":
            return "Invalid value.";
        case "unrecognized_keys":
            return "Unknown field.";
        case "custom": {
            const reason: unknown = issue.params?.reason;
            return typeof reason === "string" && Object.hasOwn(CUSTOM_MESSAGES, reason)
                ? CUSTOM_MESSAGES[reason]
                : FALLBACK_MESSAGE;
        }
        default:
            return FALLBACK_MESSAGE;
    }
}

function fieldFor(path: readonly PropertyKey[], source: RequestValidationSource): string {
    return path.length > 0 ? path.map(String).join(".") : source;
}

// Una unión no tiene un campo propio: se reporta la rama que menos falla (la que el cliente intentó) y, si empatan,
// todas, para que details siga nombrando campos en vez de «body».
function expandUnions(issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] {
    return issues.flatMap((issue) => {
        // Un discriminador inválido llega sin ramas y conserva su propio path.
        if (issue.code !== "invalid_union" || issue.errors.length === 0) return [issue];
        const branches = issue.errors;
        const fewest = Math.min(...branches.map((branch) => branch.length));
        return expandUnions(branches.filter((branch) => branch.length === fewest).flat());
    });
}

function issuesToDetails(
    allIssues: readonly z.core.$ZodIssue[],
    source: RequestValidationSource,
    data: unknown,
): ErrorDetail[] {
    const details: ErrorDetail[] = [];
    for (const issue of expandUnions(allIssues)) {
        if (issue.code === "unrecognized_keys") {
            for (const key of issue.keys) {
                const path = [...issue.path, key.slice(0, MAX_KEY_LENGTH)];
                details.push({ field: fieldFor(path, source), message: "Unknown field." });
            }
        } else {
            details.push({ field: fieldFor(issue.path, source), message: messageFor(issue, data) });
        }
        if (details.length >= MAX_DETAILS) break;
    }
    return details.slice(0, MAX_DETAILS);
}

function parseFrom<S extends z.ZodType>(
    source: RequestValidationSource,
    schema: S,
    data: unknown,
    asBadRequest = false,
): z.output<S> {
    const result = schema.safeParse(data);
    if (result.success) return result.data;
    throw new RequestValidationError(source, issuesToDetails(result.error.issues, source, data), asBadRequest);
}

export function parseBody<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
    return parseFrom("body", schema, data);
}

export function parseQuery<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
    return parseFrom("query", schema, data);
}

export function parseSearchQuery<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
    return parseFrom("query", schema, data, true);
}

export function parseParams<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
    return parseFrom("params", schema, data);
}
