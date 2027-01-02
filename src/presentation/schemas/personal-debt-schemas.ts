import { z } from "zod";
import { DEBT_CONCEPT_MAX_LENGTH } from "../../domain/entities/personal-debt.js";
import { COLLECTION_NOTE_MAX_LENGTH } from "../../domain/entities/debt-collection.js";
import { PersonalDebtStatus } from "../../domain/enums.js";
import {
    TEXT_MAX_LENGTH,
    amountField,
    dateField,
    pageShape,
    personalCategoryField,
    uuidField,
} from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const PERSONAL_DEBT_SORTABLE = ["createdAt", "date", "amountInCents", "remainingInCents"] as const;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const conceptField = z.string().trim().min(1).max(DEBT_CONCEPT_MAX_LENGTH);
const noteField = z.string().trim().max(COLLECTION_NOTE_MAX_LENGTH);

const sourceSchema = z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("MOVEMENT"), movementId: uuidField }),
    z.strictObject({
        type: z.literal("NEW_EXPENSE"),
        accountId: uuidField,
        spentInCents: amountField,
        category: personalCategoryField.optional(),
        description: z.string().trim().min(1).max(TEXT_MAX_LENGTH),
        date: dateField.optional(),
    }),
    z.strictObject({ type: z.literal("INSTALLMENT_PURCHASE"), installmentPurchaseId: uuidField }),
    z.strictObject({ type: z.literal("CASH_LOAN"), accountId: uuidField, date: dateField.optional() }),
]);

export const createPersonalDebtSchema = z.strictObject({
    contactId: uuidField,
    concept: conceptField,
    amountInCents: amountField,
    source: sourceSchema,
    dueDate: z.iso.date().optional(),
});

export const personalDebtDueDateSchema = z.strictObject({ dueDate: z.iso.date().nullable() });

export const registerCollectionSchema = z.strictObject({
    amountInCents: amountField,
    accountId: uuidField.optional(),
    note: noteField.optional(),
});

export const collectContactDebtsSchema = z.strictObject({
    accountId: uuidField,
    amountInCents: amountField,
    snapshot: z.string().regex(/^[0-9a-f]{64}$/),
    creditorAccountId: uuidField.optional(),
    note: noteField.optional(),
});

export const cancelDebtSchema = z.strictObject({ note: noteField.optional() });

export const idempotencyKeySchema = z.string().regex(IDEMPOTENCY_KEY_PATTERN);

const dayField = z.iso.date().transform((value) => new Date(`${value}T00:00:00.000Z`));

export const personalDebtListQuerySchema = z
    .strictObject({
        ...pageShape,
        estado: z.enum(PersonalDebtStatus).optional(),
        contactId: uuidField.optional(),
        cuentaId: uuidField.optional(),
        desde: dayField.optional(),
        hasta: dayField.optional(),
        ...sortFields(PERSONAL_DEBT_SORTABLE, { sortBy: "createdAt", order: "desc" }),
    })
    .refine((query) => query.desde === undefined || query.hasta === undefined || query.desde <= query.hasta, {
        path: ["desde"],
        params: { reason: "range_order" },
    });

export const collectionListQuerySchema = z.strictObject({ ...pageShape });

export type CreatePersonalDebtBody = z.output<typeof createPersonalDebtSchema>;
