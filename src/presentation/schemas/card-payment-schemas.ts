import { z } from "zod";
import { TEXT_MAX_LENGTH, amountField, dateField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const createCardPaymentSchema = z.strictObject({
    sourceAccountId: uuidField,
    amountInCents: amountField,
    description: z.string().trim().min(1).max(TEXT_MAX_LENGTH).optional(),
    date: dateField.optional(),
});

export const CARD_PAYMENT_SORTABLE = ["id", "date", "amountInCents", "createdAt"] as const;

export const cardPaymentListQuerySchema = z
    .strictObject({
        ...pageShape,
        from: dateField.optional(),
        to: dateField.optional(),
        ...sortFields(CARD_PAYMENT_SORTABLE, { sortBy: "date", order: "desc" }),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });

export type CreateCardPaymentInput = z.output<typeof createCardPaymentSchema>;
