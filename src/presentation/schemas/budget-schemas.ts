import { z } from "zod";
import { amountField, dateField, pageShape, uuidField } from "./entity-fields.js";
import { monthField, sortFields } from "./search-fields.js";

export const createBudgetSchema = z.strictObject({
    groupId: uuidField,
    categoryId: uuidField,
    limitAmountInCents: amountField,
    periodStart: dateField,
    periodEnd: dateField,
});

export const BUDGET_SORTABLE = ["id", "periodStart", "limitAmountInCents", "createdAt"] as const;

export const budgetListQuerySchema = z.strictObject({
    ...pageShape,
    grupo: uuidField,
    categoria: uuidField.optional(),
    mes: monthField.optional(),
    ...sortFields(BUDGET_SORTABLE, { sortBy: "periodStart", order: "desc" }),
});
