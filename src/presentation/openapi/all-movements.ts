import {
    GLOBAL_MOVEMENTS_DEFAULT_LIMIT,
    GLOBAL_MOVEMENTS_MAX_LIMIT,
    GLOBAL_MOVEMENTS_MAX_PAGE,
    globalMovementListQuerySchema,
} from "../schemas/all-movements-schemas.js";
import { statementCycleQuerySchema } from "../schemas/statement-cycle-schemas.js";
import { SEARCH_TOTALS_NOTE, pageWithTotals } from "./movement-totals.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const CIVIL_DATE = { type: "string", format: "date", description: "Fecha civil YYYY-MM-DD." };
const CENTS = { type: "integer", description: "Monto en centavos." };

// Estos listados admiten hasta 200 por página: el esquema Zod los declara como texto, así que los límites se fijan aquí.
function withPageBounds(query: Json): Json {
    const properties = query.properties as Record<string, Json>;
    return {
        ...query,
        properties: {
            ...properties,
            page: { type: "integer", minimum: 1, maximum: GLOBAL_MOVEMENTS_MAX_PAGE, default: 1 },
            limit: {
                type: "integer",
                minimum: 1,
                maximum: GLOBAL_MOVEMENTS_MAX_LIMIT,
                default: GLOBAL_MOVEMENTS_DEFAULT_LIMIT,
            },
        },
    };
}

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: son lecturas personales que cambian con cada movimiento.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const NOT_FOUND_NOTE =
    "Una cuenta de otro usuario, inexistente o con id mal formado responde igual (404 `account not found`), también al administrador del sistema y aunque el resto de los ids sean propios.";

const TRANSFER_NOTE =
    "Una transferencia aparece en la lista de ambas cuentas (origen y destino) de `GET /cuentas/{accountId}/movimientos` y una sola vez en este listado global.";

export function allMovementsOperations(): DocumentedOperation[] {
    return [
        {
            method: "get",
            path: "/movimientos",
            operationId: "listAllMovements",
            tag: "Movimientos",
            public: false,
            summary: "Listar los movimientos de todas las cuentas propias (o de las indicadas)",
            description: `Página { data, page, limit, total, totalPages } con los movimientos cuyo origen o destino está en las cuentas del usuario; \`accountIds\` (1 a 20 ids distintos separados por comas, sin distinguir mayúsculas) acota el alcance. ${TRANSFER_NOTE} Cada item trae todos los campos de Movement más \`accountName\` y \`destinationAccountName\` (null si no es transferencia) con el nombre vigente. Orden por omisión: \`date\` descendente; \`sortBy\` admite id, date, amountInCents y createdAt, y el empate se resuelve siempre por orden de inserción en la misma dirección, de modo que dos páginas consecutivas no repiten ni omiten movimientos si no hay escrituras entre medias. \`limit\` por omisión 50 y máximo 200 (el listado por cuenta conserva 20 y 100); \`page\` hasta 10000, pero la ventana de offset está acotada: si \`(page - 1) * limit\` supera 20000 responde 400 con \`details[0].field = "page"\` y se recorre más historia acotando con \`from\` y \`to\`. No hay cursor: la paginación es por offset con total. Los filtros type, category, from (incluido) y to (excluido) se combinan con AND. ${SEARCH_TOTALS_NOTE} Orden de comprobación: 400 de consulta antes que 404 de propiedad. ${NOT_FOUND_NOTE} Solo lectura: no escribe, no emite eventos ni auditoría.`,
            success: {
                status: 200,
                schema: "GlobalMovementPage",
                description: "Página de movimientos de las cuentas propias",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405],
            query: withPageBounds(toOpenApiSchema(globalMovementListQuerySchema)),
        },
        {
            method: "get",
            path: "/cuentas/{id}/ciclos",
            operationId: "getStatementCycleView",
            tag: "Cuentas",
            public: false,
            summary: "Vista de un ciclo de corte de una tarjeta propia, con proyecciones y total",
            description: `Solo tarjetas CREDIT con \`cutOffDay\`; otra cuenta propia responde 409 \`conflict\`. Sin \`cutOffDate\` devuelve el ciclo actual (el que contiene hoy). Un ciclo se identifica por su fecha de corte: con NEXT cubre [corte anterior, corte) y con CLOSING (corte anterior, corte]; \`startDate\` y \`endDate\` son el primer y el último día civil de fechas efectivas (inclusivos). Un movimiento real cuenta al ciclo de \`statementCutOffFor\` sobre su fecha efectiva (\`postedDate\` o, si no hay, el día civil de \`date\`); también las mensualidades, que se cargan al abrir su ciclo y se proyectan en esa fecha (un cargo anterior a esa regla sigue en el ciclo que cerró en su fecha). \`data\` son los movimientos reales del ciclo (como en GET /movimientos, más \`posting\`), paginados; \`projected\` lista sin paginar las mensualidades futuras de compras a plazos activas y las ocurrencias sin confirmar de pagos recurrentes con cargo a la tarjeta (cuyo corte sale de la fecha de la ocurrencia más \`processingDays\`); una mensualidad ya cargada y una ocurrencia ya confirmada son movimientos reales y no se proyectan. \`totals\` cubre todo el ciclo, no solo la página: cargos (EXPENSE y transferencias salientes), créditos (INCOME y transferencias entrantes, que no se restan), proyectados y \`cycleTotalInCents\` = cargos + proyectados; además \`owedFromChargesInCents\`, \`owedFromProjectedInCents\` y \`owedToMeInCents\` (lo que otras personas aún te deben de tus deudas personales ACTIVE ligadas a los cargos y mensualidades del ciclo, pendiente hoy, informativo) y \`ownShareInCents\` (cycleTotalInCents menos lo por cobrar, con piso en 0; null en ciclos CLOSED). Las deudas se leen sin bloqueo ni instantánea. \`previous\` y \`next\` son las fechas de corte vecinas o null fuera de la ventana de navegación: 24 ciclos hacia atrás y 12 hacia adelante desde el ciclo actual. Un \`cutOffDate\` que no sea día de corte de la tarjeta o salga de la ventana responde 400 con \`details[0].field = "cutOffDate"\`; un ciclo con más de 5000 movimientos responde 409. Orden: 400 de consulta, 404, 409 y 400 del ciclo. ${NOT_FOUND_NOTE} Solo lectura.`,
            success: {
                status: 200,
                schema: "StatementCycleView",
                description: "Ciclo de corte de la tarjeta",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405, 409],
            pathParams: ["id"],
            query: withPageBounds(toOpenApiSchema(statementCycleQuerySchema)),
        },
    ];
}

export function allMovementsSchemas(): Record<string, Json> {
    const projectedItem = object({
        kind: { type: "string", enum: ["INSTALLMENT", "RECURRING_PAYMENT"] },
        sourceId: { type: "string", format: "uuid", description: "La compra a plazos o el pago recurrente." },
        description: { type: "string" },
        date: { ...CIVIL_DATE, description: "Fecha de cargo de la mensualidad o de la ocurrencia." },
        amountInCents: {
            ...CENTS,
            description: "Mensualidad (la última descuenta el abono parcial) o monto del pago.",
        },
        installmentNumber: { type: "integer", nullable: true },
        totalInstallments: { type: "integer", nullable: true },
        occurrenceStatus: { type: "string", enum: ["OVERDUE", "UPCOMING", null], nullable: true },
        owedToMeInCents: {
            ...CENTS,
            description:
                "Lo que otras personas aún te deben de esta mensualidad (cuota de ese número en las deudas ACTIVE de la compra, sin pasar de amountInCents); 0 en un pago recurrente.",
        },
        projected: { type: "boolean", enum: [true] },
    });
    const totals = object({
        chargesInCents: CENTS,
        chargesCount: { type: "integer" },
        creditsInCents: CENTS,
        creditsCount: { type: "integer" },
        projectedInCents: CENTS,
        projectedCount: { type: "integer" },
        cycleTotalInCents: { ...CENTS, description: "chargesInCents + projectedInCents." },
        owedFromChargesInCents: {
            ...CENTS,
            description:
                "Lo que aún te deben de los cargos reales del ciclo: por cada cargo, lo que resta de las deudas ACTIVE ligadas a él (movimiento o mensualidad cargada), sin pasar del monto del cargo.",
        },
        owedFromProjectedInCents: {
            ...CENTS,
            description: "Suma de owedToMeInCents de las mensualidades de projected; los pagos recurrentes aportan 0.",
        },
        owedToMeInCents: {
            ...CENTS,
            description:
                "owedFromChargesInCents + owedFromProjectedInCents. Es lo pendiente hoy, también en ciclos CLOSED y FUTURE: en un ciclo CLOSED se rotula «Aun te deben de este ciclo». Informativo: no cambia cycleTotalInCents ni se suma a owed.*; igual en todas las páginas.",
        },
        statementBalanceInCents: {
            ...CENTS,
            nullable: true,
            description:
                "Solo en el último ciclo cerrado (el estado vigente por pagar): saldo al corte con piso en 0; null en los demás ciclos y si la franja desborda el tope.",
        },
        statementPaidInCents: {
            ...CENTS,
            nullable: true,
            description:
                "Solo en el último ciclo cerrado: pagos (transferencias hacia la tarjeta) posteriores al corte, sin pasar del saldo al corte; null en los demás ciclos.",
        },
        payableInCents: {
            ...CENTS,
            nullable: true,
            description:
                "Solo en el último ciclo cerrado: lo que falta por pagar de ese estado, sin cargos posteriores al corte (su fecha límite es cycle.paymentDueDate); null en los demás ciclos. Los demás totales no cambian.",
        },
        ownShareInCents: {
            ...CENTS,
            nullable: true,
            description:
                "max(0, cycleTotalInCents - owedToMeInCents), con piso en 0, en ciclos CURRENT y FUTURE; null en un ciclo CLOSED, que no lleva tu parte.",
        },
    });
    const cutOffRef = object({ cutOffDate: CIVIL_DATE });
    return {
        GlobalMovement: {
            allOf: [
                { $ref: "#/components/schemas/Movement" },
                object({
                    accountName: { type: "string" },
                    destinationAccountName: { type: "string", nullable: true },
                }),
            ],
        },
        GlobalMovementPage: pageWithTotals("GlobalMovement"),
        CycleMovement: {
            allOf: [
                { $ref: "#/components/schemas/GlobalMovement" },
                object({ posting: { $ref: "#/components/schemas/Posting" } }),
            ],
        },
        ProjectedItem: projectedItem,
        CycleTotals: totals,
        StatementCycleView: object({
            accountId: { type: "string", format: "uuid" },
            accountName: { type: "string" },
            cycle: object({
                cutOffDate: CIVIL_DATE,
                startDate: CIVIL_DATE,
                endDate: CIVIL_DATE,
                paymentDueDate: { ...CIVIL_DATE, nullable: true },
                status: { type: "string", enum: ["CLOSED", "CURRENT", "FUTURE"] },
            }),
            previous: { ...cutOffRef, nullable: true },
            next: { ...cutOffRef, nullable: true },
            totals: { $ref: "#/components/schemas/CycleTotals" },
            projected: { type: "array", items: { $ref: "#/components/schemas/ProjectedItem" } },
            data: { type: "array", items: { $ref: "#/components/schemas/CycleMovement" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
    };
}
