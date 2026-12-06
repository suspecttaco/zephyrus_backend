import { z } from "zod";
import { AccountType, PurchaseCycle } from "../../domain/enums.js";
import { amountField, nameField } from "./entity-fields.js";

const cutOffDayField = z.int().min(1).max(31);
const paymentDueDaysField = z.int().min(1).max(28);

export const createAccountSchema = z.strictObject({
    name: nameField,
    type: z.enum(AccountType),
    creditLimitInCents: amountField.nullable().optional(),
    cutOffDay: cutOffDayField.nullable().optional(),
    paymentDueDays: paymentDueDaysField.nullable().optional(),
    cutOffDayPurchaseCycle: z.enum(PurchaseCycle).optional(),
});

// El PUT conserva el contrato completo de la cuenta: el nombre es obligatorio y el tipo, si llega, debe ser el actual.
export const updateAccountSchema = z.strictObject({
    name: nameField,
    type: z.enum(AccountType).optional(),
    creditLimitInCents: amountField.nullable().optional(),
    cutOffDay: cutOffDayField.nullable().optional(),
    paymentDueDays: paymentDueDaysField.nullable().optional(),
    cutOffDayPurchaseCycle: z.enum(PurchaseCycle).optional(),
});

export type CreateAccountInput = z.output<typeof createAccountSchema>;
export type UpdateAccountInput = z.output<typeof updateAccountSchema>;
