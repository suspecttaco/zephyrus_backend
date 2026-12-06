import { z } from "zod";
import { SettlementStatus } from "../../domain/enums.js";
import { amountField, atLeastOneField, pageShape, textField, uuidField } from "./entity-fields.js";
import { pendingField, sortFields } from "./search-fields.js";

export const SETTLEMENT_SORTABLE = ["id", "amountInCents", "status", "createdAt"] as const;

export const settlementListQuerySchema = z
    .strictObject({
        ...pageShape,
        grupo: uuidField,
        pendiente: pendingField.optional(),
        fromUserId: uuidField.optional(),
        toUserId: uuidField.optional(),
        status: z.enum(SettlementStatus).optional(),
        ...sortFields(SETTLEMENT_SORTABLE, { sortBy: "createdAt", order: "asc" }),
    })
    .refine((query) => query.pendiente === undefined || query.status === undefined, {
        path: ["pendiente"],
        params: { reason: "pending_excludes_status" },
    });

export const createSettlementSchema = z.strictObject({
    groupId: uuidField,
    fromUserId: uuidField,
    toUserId: uuidField,
    amountInCents: amountField,
    notes: textField.nullable().optional(),
});

export const settleDebtSchema = createSettlementSchema;

export const updateSettlementSchema = atLeastOneField(
    z.strictObject({ notes: textField.nullable().optional(), amountInCents: amountField.optional() }),
);

export const settlementTransitionSchema = z.strictObject({ notes: textField.nullable().optional() });

export const settlementStatusChangeSchema = z.strictObject({
    estado: z.enum(SettlementStatus),
    notes: textField.nullable().optional(),
});

export function isStatusChangeBody(body: unknown): boolean {
    return typeof body === "object" && body !== null && Object.hasOwn(body, "estado");
}
