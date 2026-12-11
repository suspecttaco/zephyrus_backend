export interface SupportedCurrency {
    code: string;
    name: string;
    minorUnits: 2;
}

// Solo monedas de 2 decimales: el backend maneja centavos y `centavos / 100` debe ser siempre la cifra mayor correcta.
export const SUPPORTED_CURRENCIES: readonly SupportedCurrency[] = [
    { code: "ARS", name: "Argentine Peso", minorUnits: 2 },
    { code: "AUD", name: "Australian Dollar", minorUnits: 2 },
    { code: "BRL", name: "Brazilian Real", minorUnits: 2 },
    { code: "CAD", name: "Canadian Dollar", minorUnits: 2 },
    { code: "CHF", name: "Swiss Franc", minorUnits: 2 },
    { code: "COP", name: "Colombian Peso", minorUnits: 2 },
    { code: "CRC", name: "Costa Rican Colon", minorUnits: 2 },
    { code: "DOP", name: "Dominican Peso", minorUnits: 2 },
    { code: "EUR", name: "Euro", minorUnits: 2 },
    { code: "GBP", name: "Pound Sterling", minorUnits: 2 },
    { code: "GTQ", name: "Quetzal", minorUnits: 2 },
    { code: "MXN", name: "Mexican Peso", minorUnits: 2 },
    { code: "PEN", name: "Sol", minorUnits: 2 },
    { code: "USD", name: "US Dollar", minorUnits: 2 },
    { code: "UYU", name: "Peso Uruguayo", minorUnits: 2 },
];

export const CURRENCY_CODES = SUPPORTED_CURRENCIES.map((currency) => currency.code) as [string, ...string[]];

export const DEFAULT_CURRENCY = "MXN";

export function isSupportedCurrency(value: unknown): value is string {
    return typeof value === "string" && CURRENCY_CODES.includes(value);
}
