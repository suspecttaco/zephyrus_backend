import { z } from "zod";
import { DISPUTE_REASON_MAX_LENGTH, HOUSEHOLD_DEBT_NOTES_MAX_LENGTH } from "../../domain/entities/household-debt.js";
import { DEBT_CONCEPT_MAX_LENGTH } from "../../domain/entities/personal-debt.js";
import { HouseholdDebtStatus } from "../../domain/enums.js";
import { amountField, dateField, nameField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const HOUSEHOLD_DEBT_SORTABLE = ["createdAt", "amountInCents", "remainingInCents"] as const;

const conceptField = z.string().trim().min(1).max(DEBT_CONCEPT_MAX_LENGTH);
const notesField = z.string().trim().max(HOUSEHOLD_DEBT_NOTES_MAX_LENGTH);

const sourceSchema = z.discriminatedUnion("type", [
    z.strictObject({
        type: z.literal("NEW_EXPENSE"),
        categoryId: uuidField,
        shoppingListId: uuidField.optional(),
        description: nameField,
        spentInCents: amountField,
        date: dateField.optional(),
        paidBy: uuidField.optional(),
    }),
    z.strictObject({ type: z.literal("EXPENSE"), expenseId: uuidField }),
]);

export const createHouseholdDebtSchema = z.strictObject({
    groupId: uuidField,
    debtorId: uuidField,
    concept: conceptField,
    notes: notesField.optional(),
    amountInCents: amountField,
    source: sourceSchema,
    dueDate: z.iso.date().optional(),
});

export const householdDebtDueDateSchema = z.strictObject({ dueDate: z.iso.date().nullable() });

export const collectHouseholdDebtSchema = z.strictObject({ amountInCents: amountField });

export const disputeHouseholdDebtSchema = z.strictObject({
    reason: z.string().trim().min(1).max(DISPUTE_REASON_MAX_LENGTH),
});

export const resolveHouseholdDebtDisputeSchema = z.strictObject({ action: z.enum(["KEEP", "CANCEL"]) });

export const emptyHouseholdDebtActionSchema = z.strictObject({});

const dayField = z.iso.date().transform((value) => new Date(`${value}T00:00:00.000Z`));

export const householdDebtListQuerySchema = z
    .strictObject({
        ...pageShape,
        grupo: uuidField,
        estado: z.enum(HouseholdDebtStatus).optional(),
        rol: z.enum(["acreedor", "deudor"]).optional(),
        deudorId: uuidField.optional(),
        acreedorId: uuidField.optional(),
        gastoId: uuidField.optional(),
        desde: dayField.optional(),
        hasta: dayField.optional(),
        ...sortFields(HOUSEHOLD_DEBT_SORTABLE, { sortBy: "createdAt", order: "desc" }),
    })
    .refine((query) => query.desde === undefined || query.hasta === undefined || query.desde <= query.hasta, {
        path: ["desde"],
        params: { reason: "range_order" },
    });

export const householdDebtSummaryQuerySchema = z.strictObject({ grupo: uuidField });

export const householdDebtCollectionListQuerySchema = z.strictObject({ ...pageShape });
