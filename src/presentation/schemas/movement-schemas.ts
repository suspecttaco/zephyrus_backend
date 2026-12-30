import { z } from "zod";
import { MovementType } from "../../domain/enums.js";
import {
    TEXT_MAX_LENGTH,
    amountField,
    civilDateField,
    dateField,
    pageShape,
    personalCategoryField,
    uuidField,
} from "./entity-fields.js";
import { booleanQueryField, searchTextField, sortFields } from "./search-fields.js";

// La descripción puede ir vacía: así la aceptaba el contrato vigente de movimientos.
const descriptionField = z.string().max(TEXT_MAX_LENGTH);

export const createMovementSchema = z.strictObject({
    type: z.enum(MovementType),
    amountInCents: amountField,
    description: descriptionField,
    category: personalCategoryField.nullable().optional(),
    destinationAccountId: uuidField.nullable().optional(),
    date: dateField.nullable().optional(),
    postedDate: civilDateField.nullable().optional(),
});

export const updateMovementSchema = z.strictObject({
    type: z.enum(MovementType),
    amountInCents: amountField,
    accountId: uuidField,
    description: descriptionField,
    date: dateField,
    category: personalCategoryField.nullable().optional(),
    destinationAccountId: uuidField.nullable().optional(),
    postedDate: civilDateField.nullable().optional(),
});

export const MOVEMENT_SORTABLE = ["id", "date", "amountInCents", "createdAt"] as const;

export const movementListQuerySchema = z
    .strictObject({
        ...pageShape,
        type: z.enum(MovementType).optional(),
        category: personalCategoryField.optional(),
        from: dateField.optional(),
        to: dateField.optional(),
        q: searchTextField.optional(),
        includeTotals: booleanQueryField.default(false),
        ...sortFields(MOVEMENT_SORTABLE, { sortBy: "date", order: "desc" }),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });

export const cancelPurchaseSchema = z.strictObject({});

export type CreateMovementInput = z.output<typeof createMovementSchema>;
export type UpdateMovementInput = z.output<typeof updateMovementSchema>;
