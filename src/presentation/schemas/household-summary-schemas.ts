import { z } from "zod";
import { dateField } from "./entity-fields.js";

export const householdSummaryQuerySchema = z
    .strictObject({
        from: dateField.optional(),
        to: dateField.optional(),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });
