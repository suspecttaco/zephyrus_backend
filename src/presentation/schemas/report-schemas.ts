import { z } from "zod";
import { MAX_REPORT_RANGE_DAYS } from "../../application/report-period.js";
import { dateField, uuidField } from "./entity-fields.js";
import { monthField } from "./search-fields.js";

const DAY_MS = 86_400_000;

export const reportQuerySchema = z
    .strictObject({
        grupo: uuidField,
        mes: monthField.optional(),
        from: dateField.optional(),
        to: dateField.optional(),
    })
    .refine((query) => query.mes === undefined || (query.from === undefined && query.to === undefined), {
        path: ["mes"],
        params: { reason: "month_excludes_range" },
    })
    .refine((query) => (query.from === undefined) === (query.to === undefined), {
        path: ["from"],
        params: { reason: "range_pair" },
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    })
    .refine(
        // Con formato inválido Zod no aborta y aquí llega la cadena sin transformar.
        (query) =>
            !(query.from instanceof Date) ||
            !(query.to instanceof Date) ||
            query.to.getTime() - query.from.getTime() <= MAX_REPORT_RANGE_DAYS * DAY_MS,
        { path: ["to"], params: { reason: "range_too_long" } },
    );

export const monthlyReportQuerySchema = z.strictObject({
    mes: monthField.optional(),
    grupo: uuidField.optional(),
});
