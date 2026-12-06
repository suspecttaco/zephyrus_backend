import { z } from "zod";
import { LoanStatus } from "../../domain/enums.js";
import { amountField, pageShape, textField, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const LOAN_SORTABLE = ["id", "amountInCents", "status", "createdAt"] as const;
export const LOAN_PAYMENT_SORTABLE = ["id", "amountInCents", "createdAt"] as const;

// Prestamista y prestatario iguales no se comparan aquí: es un 422 que se decide tras autorizar (no revela pertenencia).
export const createLoanSchema = z.strictObject({
    groupId: uuidField,
    lenderId: uuidField,
    borrowerId: uuidField,
    amountInCents: amountField,
    description: textField,
});

export const liquidateLoanSchema = z.strictObject({});

export const createLoanPaymentSchema = z.strictObject({ amountInCents: amountField });

export const loanListQuerySchema = z.strictObject({
    ...pageShape,
    grupo: uuidField,
    estado: z.enum(LoanStatus).optional(),
    lenderId: uuidField.optional(),
    borrowerId: uuidField.optional(),
    ...sortFields(LOAN_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});

export const loanPaymentListQuerySchema = z.strictObject({
    ...pageShape,
    ...sortFields(LOAN_PAYMENT_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});
