export interface SupportedLocale {
    code: string;
    name: string;
}

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
    { code: "en-GB", name: "English (United Kingdom)" },
    { code: "en-US", name: "English (United States)" },
    { code: "es-AR", name: "Spanish (Argentina)" },
    { code: "es-CO", name: "Spanish (Colombia)" },
    { code: "es-ES", name: "Spanish (Spain)" },
    { code: "es-MX", name: "Spanish (Mexico)" },
    { code: "pt-BR", name: "Portuguese (Brazil)" },
];

export const LOCALE_CODES = SUPPORTED_LOCALES.map((locale) => locale.code) as [string, ...string[]];

export const DEFAULT_LOCALE = "es-MX";

export function isSupportedLocale(value: unknown): value is string {
    return typeof value === "string" && LOCALE_CODES.includes(value);
}
