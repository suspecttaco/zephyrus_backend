import { DEFAULT_CURRENCY, isSupportedCurrency } from "../currency-catalog.js";
import { DomainValidationError } from "../errors.js";
import { DEFAULT_LOCALE, isSupportedLocale } from "../locale-catalog.js";
import { DEFAULT_TIME_ZONE, isSupportedTimeZone } from "../time-zone-catalog.js";

export const Theme = { LIGHT: "LIGHT", DARK: "DARK", SYSTEM: "SYSTEM" } as const;
export type Theme = (typeof Theme)[keyof typeof Theme];

export const Palette = { BOSQUE: "BOSQUE", MARINO: "MARINO", ARCILLA: "ARCILLA", CIRUELA: "CIRUELA" } as const;
export type Palette = (typeof Palette)[keyof typeof Palette];

export interface PreferenceValues {
    currency: string;
    theme: Theme;
    locale: string;
    timeZone: string;
    palette: Palette;
    reminderLeadDays: number;
    cardCutOffReminders: boolean;
    cardPaymentReminders: boolean;
    installmentChargeReminders: boolean;
    recurringPaymentReminders: boolean;
    debtReminders: boolean;
}

export const MAX_REMINDER_LEAD_DAYS = 30;

export type ReminderSettings = Pick<
    PreferenceValues,
    | "reminderLeadDays"
    | "cardCutOffReminders"
    | "cardPaymentReminders"
    | "installmentChargeReminders"
    | "recurringPaymentReminders"
    | "debtReminders"
>;

export const DEFAULT_REMINDER_SETTINGS: Readonly<ReminderSettings> = {
    reminderLeadDays: 3,
    cardCutOffReminders: true,
    cardPaymentReminders: true,
    installmentChargeReminders: true,
    recurringPaymentReminders: true,
    debtReminders: true,
};

export type PreferenceKey = keyof PreferenceValues;
export type ExplicitPreferences = Partial<PreferenceValues>;
export type PreferencePatch = { [K in PreferenceKey]?: PreferenceValues[K] | null };

export const DEFAULT_PREFERENCES: Readonly<PreferenceValues> = {
    currency: DEFAULT_CURRENCY,
    theme: Theme.LIGHT,
    locale: DEFAULT_LOCALE,
    timeZone: DEFAULT_TIME_ZONE,
    palette: Palette.BOSQUE,
    ...DEFAULT_REMINDER_SETTINGS,
};

// Orden fijo: `changed` y el objeto guardado salen siempre en el mismo orden.
const KEYS: readonly PreferenceKey[] = [
    "cardCutOffReminders",
    "cardPaymentReminders",
    "currency",
    "debtReminders",
    "installmentChargeReminders",
    "locale",
    "palette",
    "recurringPaymentReminders",
    "reminderLeadDays",
    "theme",
    "timeZone",
];

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const isLeadDays = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_REMINDER_LEAD_DAYS;

const VALIDATORS: { readonly [K in PreferenceKey]: (value: unknown) => value is PreferenceValues[K] } = {
    currency: isSupportedCurrency,
    theme: (value): value is Theme => typeof value === "string" && (Object.values(Theme) as string[]).includes(value),
    locale: isSupportedLocale,
    timeZone: isSupportedTimeZone,
    palette: (value): value is Palette =>
        typeof value === "string" && (Object.values(Palette) as string[]).includes(value),
    reminderLeadDays: isLeadDays,
    cardCutOffReminders: isBoolean,
    cardPaymentReminders: isBoolean,
    installmentChargeReminders: isBoolean,
    recurringPaymentReminders: isBoolean,
    debtReminders: isBoolean,
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitize(raw: unknown): ExplicitPreferences {
    if (!isRecord(raw)) return {};
    const explicit: Record<string, unknown> = {};
    for (const key of KEYS) {
        if (VALIDATORS[key](raw[key])) explicit[key] = raw[key];
    }
    return explicit;
}

export class UserPreferences {
    private constructor(
        readonly userId: string,
        readonly explicit: Readonly<ExplicitPreferences>,
        readonly updatedAt: Date | null,
    ) {}

    static empty(userId: string): UserPreferences {
        return new UserPreferences(userId.toLowerCase(), {}, null);
    }

    // Tolerante: un valor retirado del catálogo o una clave ajena no pueden romper la lectura.
    static restore(props: { userId: string; raw: unknown; updatedAt: Date | null }): UserPreferences {
        return new UserPreferences(props.userId.toLowerCase(), sanitize(props.raw), props.updatedAt);
    }

    effective(): PreferenceValues {
        return { ...DEFAULT_PREFERENCES, ...this.explicit };
    }

    reminderSettings(): ReminderSettings {
        const values = this.effective();
        return {
            reminderLeadDays: values.reminderLeadDays,
            cardCutOffReminders: values.cardCutOffReminders,
            cardPaymentReminders: values.cardPaymentReminders,
            installmentChargeReminders: values.installmentChargeReminders,
            recurringPaymentReminders: values.recurringPaymentReminders,
            debtReminders: values.debtReminders,
        };
    }

    apply(patch: PreferencePatch, now: Date): { preferences: UserPreferences; changed: PreferenceKey[] } {
        const resolved: Record<string, unknown> = {};
        for (const key of KEYS) {
            const requested = patch[key];
            if (requested !== undefined && requested !== null && !VALIDATORS[key](requested)) {
                throw new DomainValidationError(`${key} is not a supported value`);
            }
            const kept = requested === undefined ? this.explicit[key] : requested;
            if (kept !== null && kept !== undefined) resolved[key] = kept;
        }
        const next = sanitize(resolved);
        const changed = KEYS.filter((key) => this.explicit[key] !== next[key]);
        if (changed.length === 0) return { preferences: this, changed };
        return { preferences: new UserPreferences(this.userId, next, now), changed };
    }
}
