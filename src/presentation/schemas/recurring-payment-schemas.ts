import { z } from "zod";
import { daysBetween, daysInMonth } from "../../domain/civil-date.js";
import { RecurringFrequency } from "../../domain/enums.js";
import { normalizeId } from "../../domain/identifiers.js";
import { MAX_OCCURRENCE_RANGE_DAYS } from "../../application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import { RECURRING_MAX_PROCESSING_DAYS } from "../../domain/entities/recurring-payment.js";
import {
    amountField,
    civilDateField,
    dateField,
    nameField,
    pageShape,
    personalCategoryField,
    textField,
} from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const RECURRING_PAYMENT_SORTABLE = ["name", "amountInCents", "createdAt", "id"] as const;

// No valida el formato: una cuenta o un pago mal formados son recursos inexistentes (404 uniforme), no un 400.
const idField = z.string().min(1).max(128).transform(normalizeId);

// Un 29 de febrero se admite: cae el 28 en los años comunes.
const LEAP_YEAR = 2024;

export const recurringPaymentSchema = z
    .strictObject({
        name: nameField,
        amountInCents: amountField,
        frequency: z.enum(RecurringFrequency),
        payDay: z.int().min(1).max(31),
        payMonth: z.int().min(1).max(12).nullable().optional(),
        startDate: civilDateField.optional(),
        accountId: idField,
        category: personalCategoryField.nullable().optional(),
        processingDays: z.int().min(0).max(RECURRING_MAX_PROCESSING_DAYS).optional(),
    })
    .superRefine((value, ctx) => {
        if (value.frequency === RecurringFrequency.WEEKLY && value.payDay > 7) {
            ctx.addIssue({ code: "custom", path: ["payDay"], params: { reason: "weekly_pay_day" } });
        }
        const { payMonth } = value;
        if (value.frequency === RecurringFrequency.YEARLY) {
            if (payMonth === undefined || payMonth === null) {
                ctx.addIssue({ code: "custom", path: ["payMonth"], params: { reason: "pay_month_required" } });
            } else if (value.payDay > daysInMonth(LEAP_YEAR, payMonth)) {
                ctx.addIssue({ code: "custom", path: ["payDay"], params: { reason: "pay_day_invalid_for_month" } });
            }
        } else if (payMonth !== undefined && payMonth !== null) {
            ctx.addIssue({ code: "custom", path: ["payMonth"], params: { reason: "pay_month_forbidden" } });
        }
    });

export const confirmRecurringPaymentSchema = z.strictObject({
    occurrenceDate: civilDateField,
    paidAt: dateField.optional(),
    postedDate: civilDateField.nullable().optional(),
    amountInCents: amountField.optional(),
    description: textField.optional(),
});

export const recurringPaymentListQuerySchema = z.strictObject({
    ...pageShape,
    accountId: idField.optional(),
    frequency: z.enum(RecurringFrequency).optional(),
    category: personalCategoryField.optional(),
    ...sortFields(RECURRING_PAYMENT_SORTABLE, { sortBy: "name", order: "asc" }),
});

export const occurrencesQuerySchema = z
    .strictObject({
        ...pageShape,
        from: civilDateField,
        to: civilDateField,
        accountId: idField.optional(),
        paymentId: idField.optional(),
    })
    .superRefine((query, ctx) => {
        const span = daysBetween(query.from, query.to);
        if (span <= 0) ctx.addIssue({ code: "custom", path: ["from"], params: { reason: "range_order" } });
        else if (span > MAX_OCCURRENCE_RANGE_DAYS) {
            ctx.addIssue({ code: "custom", path: ["to"], params: { reason: "range_too_long" } });
        }
    });

export type RecurringPaymentBody = z.output<typeof recurringPaymentSchema>;
export type ConfirmRecurringPaymentBody = z.output<typeof confirmRecurringPaymentSchema>;
