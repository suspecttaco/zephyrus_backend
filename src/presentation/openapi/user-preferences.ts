import { SUPPORTED_CURRENCIES } from "../../domain/currency-catalog.js";
import { MAX_REMINDER_LEAD_DAYS, Palette, Theme } from "../../domain/entities/user-preferences.js";
import { SUPPORTED_LOCALES } from "../../domain/locale-catalog.js";
import { SUPPORTED_TIME_ZONES } from "../../domain/time-zone-catalog.js";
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
    "Las preferencias de otro usuario, de un usuario inexistente o con id mal formado responden igual (404), también al administrador del sistema.";

const PRESENTATION_NOTE =
    "`currency`, `theme`, `locale` y `palette` son solo de presentación: no convierten montos ni cambian ningún cálculo. Los montos del servidor siguen siendo centavos enteros sin moneda. La excepción es `timeZone`, que fija el calendario de negocio del usuario.";

const TIME_ZONE_NOTE =
    "Zona IANA del usuario (valor de `GET /zonas-horarias`; `America/Mexico_City` por defecto). El servidor calcula con ella el día civil de hoy, los cortes, los ciclos, las fechas límite de pago, las mensualidades, los pagos recurrentes y vencidos, el mes del tablero y de los reportes, y los nombres de archivo y rótulos de las exportaciones. Los instantes guardados (`date`, `createdAt`) no cambian, ni las fechas civiles ya guardadas; cambiarla surte efecto en la siguiente lectura y los días civiles que se derivan en cada lectura (movimientos sin `postedDate`) se recalculan con la zona vigente.";

const CURRENCY_NOTE =
    "Solo de presentación: no convierte montos ni cambia la contabilidad; el cliente usa el código para formatear los mismos centavos (`amountInCents / 100`).";

const LOCALE_NOTE =
    "Solo de presentación: etiqueta BCP 47 para formatear fechas, números e importes con `Intl`. No traduce contenido ni errores del servidor.";

const PALETTE_NOTE =
    "Solo de presentación: paleta de colores de la interfaz (`BOSQUE` por defecto). No cambia montos ni cálculos.";

const LEAD_DAYS_NOTE =
    "Días de antelación (0 a 30, 3 por defecto) con los que se generan los recordatorios de pago dentro de la app: se avisa cuando la fecha cae entre hoy y hoy más estos días.";

const REMINDER_NOTE =
    "Las claves `reminderLeadDays`, `cardCutOffReminders`, `cardPaymentReminders`, `installmentChargeReminders`, `recurringPaymentReminders` y `debtReminders` configuran los recordatorios; los interruptores están activos por defecto.";

const reminderSwitch = (what: string): Json => ({
    type: "boolean",
    description: `Recordatorios de ${what} (activo por defecto).`,
});

export function userPreferencesOperations(): DocumentedOperation[] {
    const common = { tag: "Usuarios", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: "/usuarios/{id}/preferencias",
            operationId: "getUserPreferences",
            summary: "Leer las preferencias del usuario autenticado",
            description: `${PRESENTATION_NOTE} Devuelve las preferencias efectivas (las guardadas sobre los valores por defecto \`MXN\`, \`LIGHT\`, \`es-MX\`, \`America/Mexico_City\`, \`BOSQUE\`, 3 días de antelación y recordatorios activos); \`updatedAt\` es \`null\` si nunca se modificaron. Cualquier rol lee las propias. ${NOT_FOUND_NOTE}`,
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
            description: `${PRESENTATION_NOTE} Fusiona solo las claves enviadas; \`null\` reinicia esa preferencia a su valor por defecto y una clave ausente no se toca. Se exige al menos una clave; las desconocidas y los valores fuera del catálogo responden 400. Un cambio sin efecto responde 200 sin modificar \`updatedAt\`. \`currency\`: ${CURRENCY_NOTE} \`locale\`: ${LOCALE_NOTE} \`palette\`: ${PALETTE_NOTE} ${REMINDER_NOTE} ${NOT_FOUND_NOTE}`,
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
            path: "/zonas-horarias",
            operationId: "listTimeZones",
            summary: "Catálogo de zonas horarias admitidas como preferencia",
            description: `Lista cerrada, ordenada por \`code\`, de las zonas IANA canónicas más \`UTC\`; \`name\` es el último segmento del código sin guiones bajos. ${TIME_ZONE_NOTE}`,
            success: { status: 200, schema: "TimeZoneList", description: "Catálogo completo", headers: NO_STORE },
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
    const timeZoneCodes = SUPPORTED_TIME_ZONES.map((zone) => zone.code);
    const themes = Object.values(Theme);
    const palettes = Object.values(Palette);
    return {
        UserPreferences: object({
            userId: UUID,
            currency: { type: "string", enum: currencyCodes, description: CURRENCY_NOTE },
            theme: { type: "string", enum: themes },
            locale: { type: "string", enum: localeCodes, description: LOCALE_NOTE },
            timeZone: { type: "string", enum: timeZoneCodes, description: TIME_ZONE_NOTE },
            palette: { type: "string", enum: palettes, description: PALETTE_NOTE },
            reminderLeadDays: {
                type: "integer",
                minimum: 0,
                maximum: MAX_REMINDER_LEAD_DAYS,
                description: LEAD_DAYS_NOTE,
            },
            cardCutOffReminders: reminderSwitch("corte de tarjeta"),
            cardPaymentReminders: reminderSwitch("fecha límite de pago de tarjeta"),
            installmentChargeReminders: reminderSwitch("mensualidades de tarjetas sin día de corte"),
            recurringPaymentReminders: reminderSwitch("pagos recurrentes"),
            debtReminders: reminderSwitch("vencimiento de deudas"),
            updatedAt: { type: "string", format: "date-time", nullable: true },
        }),
        UpdateUserPreferences: {
            ...toOpenApiSchema(updateUserPreferencesSchema),
            example: {
                currency: "USD",
                theme: "DARK",
                locale: "en-US",
                timeZone: "America/Mazatlan",
                palette: "MARINO",
                reminderLeadDays: 5,
                debtReminders: false,
            },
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
        TimeZone: object({
            code: { type: "string", enum: timeZoneCodes },
            name: { type: "string" },
        }),
        TimeZoneList: object({ data: { type: "array", items: { $ref: "#/components/schemas/TimeZone" } } }),
        LocaleList: object({ data: { type: "array", items: { $ref: "#/components/schemas/Locale" } } }),
    };
}
