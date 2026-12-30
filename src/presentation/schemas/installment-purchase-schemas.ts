import { z } from "zod";
import {
    amountField,
    civilDateField,
    MAX_SPLIT_ENTRIES,
    pageShape,
    personalCategoryField,
    textField,
    uuidField,
} from "./entity-fields.js";
import { pendingField, sortFields } from "./search-fields.js";

export const INSTALLMENT_PURCHASE_SORTABLE = [
    "id",
    "createdAt",
    "startDate",
    "totalAmountInCents",
    "monthlyPaymentInCents",
    "nextChargeDate",
] as const;

export const MAX_INSTALLMENTS = 120;

const installmentsField = z.int().min(1).max(MAX_INSTALLMENTS);

// La mensualidad es el cociente redondeado hacia arriba; se comprueba con enteros para evitar flotantes.
// Si algún campo ya es inválido se reporta solo ese: la incoherencia sería ruido sobre el mismo error.
function isCeilingQuotient(total: number, installments: number, monthly: number): boolean {
    if (total < 1 || monthly < 1 || installments < 1 || installments > MAX_INSTALLMENTS) return true;
    return monthly * installments >= total && (monthly - 1) * installments < total;
}

export const createInstallmentPurchaseSchema = z
    .strictObject({
        accountId: uuidField,
        description: textField,
        totalAmountInCents: amountField,
        totalInstallments: installmentsField,
        monthlyPaymentInCents: amountField,
        category: personalCategoryField.nullable().optional(),
        postedDate: civilDateField.nullable().optional(),
    })
    .refine(
        (value) => isCeilingQuotient(value.totalAmountInCents, value.totalInstallments, value.monthlyPaymentInCents),
        { path: ["monthlyPaymentInCents"], params: { reason: "monthly_payment_mismatch" } },
    );

const EDITABLE_PURCHASE_FIELDS = ["description", "category", "totalAmountInCents", "totalInstallments"] as const;

const debtAmountsField = z
    .array(z.strictObject({ debtId: uuidField, amountInCents: amountField }))
    .min(1)
    .max(MAX_SPLIT_ENTRIES)
    .refine((entries) => new Set(entries.map((entry) => entry.debtId)).size === entries.length, {
        params: { reason: "duplicate_debt" },
    });

export const editInstallmentPurchaseSchema = z
    .strictObject({
        description: textField.optional(),
        category: personalCategoryField.nullable().optional(),
        totalAmountInCents: amountField.optional(),
        totalInstallments: installmentsField.optional(),
        debtAmounts: debtAmountsField.optional(),
    })
    // debtAmounts solo acompaña a una edición de la compra: por sí solo no es un cambio de la compra.
    .refine((value) => EDITABLE_PURCHASE_FIELDS.some((field) => value[field] !== undefined), {
        params: { reason: "at_least_one_field" },
    });

export const installmentPostingDateSchema = z.strictObject({ postedDate: civilDateField.nullable() });

// Dos ramas estrictas excluyentes: o mensualidades completas (count) o un monto libre.
export const advanceByCountSchema = z.strictObject({ count: installmentsField });
export const advanceByAmountSchema = z.strictObject({ amountInCents: amountField });
export const advanceInstallmentsSchema = z.union([advanceByCountSchema, advanceByAmountSchema]);

// pendingField parsea "true" | "false"; aquí significa «activa».
export const installmentPurchaseListQuerySchema = z.strictObject({
    ...pageShape,
    cuenta: uuidField.optional(),
    activa: pendingField.optional(),
    ...sortFields(INSTALLMENT_PURCHASE_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});
