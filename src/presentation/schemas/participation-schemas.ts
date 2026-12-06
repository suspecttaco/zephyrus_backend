import { z } from "zod";
import { amountField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const PARTICIPATION_SORTABLE = ["id", "amountInCents", "createdAt"] as const;

export const participationListQuerySchema = z.strictObject({
    ...pageShape,
    expenseId: uuidField,
    ...sortFields(PARTICIPATION_SORTABLE, { sortBy: "createdAt", order: "asc" }),
});

export const createParticipationSchema = z.strictObject({
    expenseId: uuidField,
    userId: uuidField,
    amountInCents: amountField,
});

export const updateParticipationSchema = z.strictObject({ amountInCents: amountField });
