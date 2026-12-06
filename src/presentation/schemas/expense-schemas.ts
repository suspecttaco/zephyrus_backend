import { z } from "zod";
import { FULL_BASIS_POINTS } from "../../domain/expense-split.js";
import type { SplitRequest } from "../../domain/expense-split.js";
import {
    MAX_SPLIT_ENTRIES,
    amountField,
    atLeastOneField,
    dateField,
    nameField,
    pageShape,
    textField,
    uuidField,
} from "./entity-fields.js";
import { monthField, sortFields } from "./search-fields.js";

const splitEntry = z.strictObject({ userId: uuidField, amountInCents: amountField });

const splitField = z
    .array(splitEntry)
    .min(1)
    .max(MAX_SPLIT_ENTRIES)
    .refine((entries) => new Set(entries.map((entry) => entry.userId)).size === entries.length, {
        params: { reason: "split_duplicate_user" },
    });

export const createExpenseSchema = z.strictObject({
    groupId: uuidField,
    categoryId: uuidField,
    shoppingListId: uuidField.optional(),
    description: nameField,
    notes: textField.nullable().optional(),
    amountInCents: amountField,
    date: dateField.optional(),
    paidBy: uuidField.optional(),
    split: splitField,
});

const noDuplicateUsers = (entries: { userId: string }[]) =>
    new Set(entries.map((entry) => entry.userId)).size === entries.length;
const duplicateUsers = { params: { reason: "split_duplicate_user" } };

const participants = <T extends z.ZodType<{ userId: string }>>(entry: T) =>
    z.array(entry).min(1).max(MAX_SPLIT_ENTRIES).refine(noDuplicateUsers, duplicateUsers);

const expenseFields = {
    groupId: uuidField,
    categoryId: uuidField,
    description: nameField,
    notes: textField.nullable().optional(),
    amountInCents: amountField,
    date: dateField.optional(),
    paidBy: uuidField.optional(),
};

const splitExpenseBody = z.discriminatedUnion("splitType", [
    z.strictObject({
        ...expenseFields,
        splitType: z.literal("equal"),
        participants: participants(z.strictObject({ userId: uuidField })),
    }),
    z.strictObject({
        ...expenseFields,
        splitType: z.literal("percentage"),
        participants: participants(
            z.strictObject({ userId: uuidField, basisPoints: z.int().min(1).max(FULL_BASIS_POINTS) }),
        ),
    }),
    z.strictObject({
        ...expenseFields,
        splitType: z.literal("shares"),
        participants: participants(z.strictObject({ userId: uuidField, shares: z.int().min(1).max(1000) })),
    }),
    z.strictObject({
        ...expenseFields,
        splitType: z.literal("exact"),
        participants: participants(z.strictObject({ userId: uuidField, amountInCents: amountField })),
    }),
]);

export const splitExpenseSchema = splitExpenseBody.transform(({ splitType, participants: entries, ...common }) => ({
    ...common,
    split: { type: splitType, participants: entries } as SplitRequest,
}));

export const updateExpenseSchema = atLeastOneField(
    z.strictObject({
        categoryId: uuidField.optional(),
        shoppingListId: uuidField.nullable().optional(),
        description: nameField.optional(),
        notes: textField.nullable().optional(),
        amountInCents: amountField.optional(),
        date: dateField.optional(),
        split: splitField.optional(),
    }),
);

export const EXPENSE_SORTABLE = ["id", "date", "amountInCents", "createdAt"] as const;

export const expenseListQuerySchema = z
    .strictObject({
        ...pageShape,
        grupo: uuidField,
        categoria: uuidField.optional(),
        mes: monthField.optional(),
        from: dateField.optional(),
        to: dateField.optional(),
        ...sortFields(EXPENSE_SORTABLE, { sortBy: "date", order: "desc" }),
    })
    .refine((query) => query.mes === undefined || (query.from === undefined && query.to === undefined), {
        path: ["mes"],
        params: { reason: "month_excludes_range" },
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });
