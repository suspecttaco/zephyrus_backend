import { z } from "zod";
import { amountField, civilDateField, pageShape, textField, uuidField } from "./entity-fields.js";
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
        postedDate: civilDateField.nullable().optional(),
    })
    .refine(
        (value) => isCeilingQuotient(value.totalAmountInCents, value.totalInstallments, value.monthlyPaymentInCents),
        { path: ["monthlyPaymentInCents"], params: { reason: "monthly_payment_mismatch" } },
    );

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
