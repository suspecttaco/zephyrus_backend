import { SUPPORTED_CURRENCIES } from "../../domain/currency-catalog.js";
import { Theme } from "../../domain/entities/user-preferences.js";
import { SUPPORTED_LOCALES } from "../../domain/locale-catalog.js";
import { updateUserPreferencesSchema } from "../schemas/user-preferences-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: las preferencias son personales y cambian con cada PATCH.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const NOT_FOUND_NOTE =
    "Las preferencias de otro usuario, de un usuario inexistente o con id mal formado responden igual (404), también al administrador global.";

const PRESENTATION_NOTE =
    "Las preferencias son solo de presentación: no convierten montos ni cambian ningún cálculo. Los montos del servidor siguen siendo centavos enteros sin moneda.";

const CURRENCY_NOTE =
    "Solo de presentación: no convierte montos ni cambia la contabilidad; el cliente usa el código para formatear los mismos centavos (`amountInCents / 100`).";

const LOCALE_NOTE =
    "Solo de presentación: etiqueta BCP 47 para formatear fechas, números e importes con `Intl`. No traduce contenido ni errores del servidor.";

export function userPreferencesOperations(): DocumentedOperation[] {
    const common = { tag: "Usuarios", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: "/usuarios/{id}/preferencias",
            operationId: "getUserPreferences",
            summary: "Leer las preferencias del usuario autenticado",
            description: `${PRESENTATION_NOTE} Devuelve las preferencias efectivas (las guardadas sobre los valores por defecto \`MXN\`, \`LIGHT\`, \`es-MX\`); \`updatedAt\` es \`null\` si nunca se modificaron. Cualquier rol lee las propias. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "UserPreferences",
                description: "Preferencias efectivas",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "patch",
            path: "/usuarios/{id}/preferencias",
            operationId: "updateUserPreferences",
            summary: "Actualizar parcialmente las preferencias del usuario autenticado",
            description: `${PRESENTATION_NOTE} Fusiona solo las claves enviadas; \`null\` reinicia esa preferencia a su valor por defecto y una clave ausente no se toca. Se exige al menos una clave; las desconocidas y los valores fuera del catálogo responden 400. Un cambio sin efecto responde 200 sin modificar \`updatedAt\`. \`currency\`: ${CURRENCY_NOTE} \`locale\`: ${LOCALE_NOTE} ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "UserPreferences",
                description: "Preferencias efectivas tras el cambio",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/UpdateUserPreferences" },
        },
        {
            ...common,
            method: "get",
            path: "/monedas",
            operationId: "listCurrencies",
            summary: "Catálogo de monedas admitidas como preferencia",
            description: `Lista cerrada, ordenada por código, de monedas ISO 4217 con exactamente 2 decimales (\`minorUnits\`). ${CURRENCY_NOTE}`,
            success: { status: 200, schema: "CurrencyList", description: "Catálogo completo", headers: NO_STORE },
            errors: [400, 401, 405],
        },
        {
            ...common,
            method: "get",
            path: "/locales",
            operationId: "listLocales",
            summary: "Catálogo de locales admitidos como preferencia",
            description: `Lista cerrada, ordenada por código, de etiquetas \`idioma-REGIÓN\` listas para \`Intl\`. ${LOCALE_NOTE}`,
            success: { status: 200, schema: "LocaleList", description: "Catálogo completo", headers: NO_STORE },
            errors: [400, 401, 405],
        },
    ];
}

export function userPreferencesSchemas(): Record<string, Json> {
    const currencyCodes = SUPPORTED_CURRENCIES.map((currency) => currency.code);
    const localeCodes = SUPPORTED_LOCALES.map((locale) => locale.code);
    const themes = Object.values(Theme);
    return {
        UserPreferences: object({
            userId: UUID,
            currency: { type: "string", enum: currencyCodes, description: CURRENCY_NOTE },
            theme: { type: "string", enum: themes },
            locale: { type: "string", enum: localeCodes, description: LOCALE_NOTE },
            updatedAt: { type: "string", format: "date-time", nullable: true },
        }),
        UpdateUserPreferences: {
            ...toOpenApiSchema(updateUserPreferencesSchema),
            example: { currency: "USD", theme: "DARK", locale: "en-US" },
        },
        Currency: object({
            code: { type: "string", enum: currencyCodes },
            name: { type: "string" },
            minorUnits: { type: "integer", enum: [2] },
        }),
        CurrencyList: object({ data: { type: "array", items: { $ref: "#/components/schemas/Currency" } } }),
        Locale: object({
            code: { type: "string", enum: localeCodes },
            name: { type: "string" },
        }),
        LocaleList: object({ data: { type: "array", items: { $ref: "#/components/schemas/Locale" } } }),
    };
}
