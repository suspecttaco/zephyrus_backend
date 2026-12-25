import { pageOf } from "./openapi.js";

type Json = Record<string, unknown>;

const CENTS = { type: "integer" };

export const MOVEMENT_TOTALS_SCHEMA: Json = {
    type: "object",
    required: [
        "incomeInCents",
        "expenseInCents",
        "transferInCents",
        "netInCents",
        "incomeCount",
        "expenseCount",
        "transferCount",
    ],
    properties: {
        incomeInCents: { ...CENTS, description: "Suma en centavos de los INCOME que cumplen el filtro." },
        expenseInCents: { ...CENTS, description: "Suma en centavos de los EXPENSE que cumplen el filtro." },
        transferInCents: {
            ...CENTS,
            description: "Suma en centavos de las TRANSFER que cumplen el filtro; no es direccional.",
        },
        netInCents: { ...CENTS, description: "incomeInCents - expenseInCents; las transferencias no entran." },
        incomeCount: { type: "integer", minimum: 0 },
        expenseCount: { type: "integer", minimum: 0 },
        transferCount: { type: "integer", minimum: 0 },
    },
};

// `totals` solo aparece con includeTotals=true.
export function pageWithTotals(item: string): Json {
    const page = pageOf(item) as { properties: Record<string, Json> };
    return { ...page, properties: { ...page.properties, totals: { $ref: "#/components/schemas/MovementTotals" } } };
}

export const SEARCH_TOTALS_NOTE =
    "`q` (1 a 100 caracteres tras recortar, sin caracteres de control, una sola vez) busca esa subcadena de forma literal en `description`: no distingue mayúsculas ni acentos (la ñ sigue siendo distinta de la n), y `%`, `_` y `\\` valen como texto; se combina con AND con los demás filtros. Con `includeTotals=true` (por omisión `false`; otro valor responde 400) la respuesta agrega `totals` con las sumas en centavos y los conteos de INCOME, EXPENSE y TRANSFER de todos los movimientos que cumplen el filtro completo (type, category, from, to, q y las cuentas), sin importar `page`, `limit`, `sortBy` ni `order`; `netInCents` = ingresos - egresos; una transferencia cuenta una vez y sin dirección; `total` pasa a ser la suma de los tres conteos. La página y `totals` son dos lecturas sin transacción común: una escritura concurrente puede hacerlos diferir por un movimiento, igual que `data` y `total`. Sin `includeTotals` el cuerpo no cambia.";
