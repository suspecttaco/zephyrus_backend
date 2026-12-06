import { z } from "zod";
import { InvestmentStatus } from "../../domain/enums.js";
import { amountField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const INVESTMENT_SORTABLE = ["id", "name", "investedInCents", "createdAt"] as const;
export const INVESTMENT_CONTRIBUTION_SORTABLE = ["id", "amountInCents", "createdAt"] as const;
export const INVESTMENT_RETURN_SORTABLE = ["id", "amountInCents", "createdAt"] as const;

export const INVESTMENT_NAME_MAX = 120;
export const INVESTMENT_RETURN_DESCRIPTION_MAX = 500;
export const EXPECTED_RETURN_MAX = 1000;

// Porcentaje anual con a lo sumo 2 decimales; el redondeo evita falsos rechazos de coma flotante (1.1 * 100 = 110.00000000000001).
const expectedReturnField = z
    .number()
    .min(0)
    .max(EXPECTED_RETURN_MAX)
    .refine((value) => Math.round(value * 100) / 100 === value, { params: { reason: "at_most_two_decimals" } });

const signedAmountField = z
    .int()
    .min(-Number.MAX_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .refine((value) => value !== 0, { params: { reason: "non_zero" } });

export const createInvestmentSchema = z.strictObject({
    groupId: uuidField,
    name: z.string().trim().min(1).max(INVESTMENT_NAME_MAX),
    expectedReturn: expectedReturnField.nullable().optional(),
});

export const createInvestmentContributionSchema = z.strictObject({
    accountId: uuidField,
    amountInCents: amountField,
});

export const createInvestmentReturnSchema = z.strictObject({
    amountInCents: signedAmountField,
    description: z.string().trim().min(1).max(INVESTMENT_RETURN_DESCRIPTION_MAX).optional(),
});

export const investmentListQuerySchema = z.strictObject({
    ...pageShape,
    grupo: uuidField,
    estado: z.enum(InvestmentStatus).optional(),
    ...sortFields(INVESTMENT_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});

export const investmentContributionListQuerySchema = z.strictObject({
    ...pageShape,
    userId: uuidField.optional(),
    ...sortFields(INVESTMENT_CONTRIBUTION_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});

export const investmentReturnListQuerySchema = z.strictObject({
    ...pageShape,
    ...sortFields(INVESTMENT_RETURN_SORTABLE, { sortBy: "createdAt", order: "desc" }),
});
