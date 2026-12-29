import { z } from "zod";
import { CURRENCY_CODES } from "../../domain/currency-catalog.js";
import { MAX_REMINDER_LEAD_DAYS, Palette, Theme } from "../../domain/entities/user-preferences.js";
import { LOCALE_CODES } from "../../domain/locale-catalog.js";
import { TIME_ZONE_CODES } from "../../domain/time-zone-catalog.js";
import { atLeastOneField } from "./entity-fields.js";

// `null` reinicia la preferencia a su valor por defecto; una clave ausente no se toca.
export const updateUserPreferencesSchema = atLeastOneField(
    z.strictObject({
        currency: z.enum(CURRENCY_CODES).nullable().optional(),
        theme: z.enum(Theme).nullable().optional(),
        locale: z.enum(LOCALE_CODES).nullable().optional(),
        timeZone: z.enum(TIME_ZONE_CODES).nullable().optional(),
        palette: z.enum(Palette).nullable().optional(),
        reminderLeadDays: z.int().min(0).max(MAX_REMINDER_LEAD_DAYS).nullable().optional(),
        cardCutOffReminders: z.boolean().nullable().optional(),
        cardPaymentReminders: z.boolean().nullable().optional(),
        installmentChargeReminders: z.boolean().nullable().optional(),
        recurringPaymentReminders: z.boolean().nullable().optional(),
        debtReminders: z.boolean().nullable().optional(),
    }),
);
