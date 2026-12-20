import {
    DASHBOARD_RECENT_DEFAULT,
    DASHBOARD_RECENT_MAX,
    DASHBOARD_UPCOMING_DEFAULT_DAYS,
    DASHBOARD_UPCOMING_MAX_DAYS,
    dashboardQuerySchema,
} from "../schemas/dashboard-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const CIVIL_DATE = {
    type: "string",
    format: "date",
    description: "Fecha civil YYYY-MM-DD en la zona del usuario (`timeZone` de sus preferencias).",
};
const SIGNED_CENTS = { type: "integer", description: "Monto en centavos." };
const CENTS = { type: "integer", minimum: 0, description: "Monto en centavos." };
const CONCEPTS = ["LOAN", "HOUSEHOLD_EXPENSE", "SETTLEMENT", "PERSONAL_DEBT"];

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

function nullable(schema: Json): Json {
    return { ...schema, nullable: true };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: el tablero cambia con cada movimiento.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

function withBounds(query: Json): Json {
    const properties = query.properties as Record<string, Json>;
    return {
        ...query,
        properties: {
            ...properties,
            recentLimit: {
                type: "integer",
                minimum: 1,
                maximum: DASHBOARD_RECENT_MAX,
                default: DASHBOARD_RECENT_DEFAULT,
            },
            upcomingDays: {
                type: "integer",
                minimum: 1,
                maximum: DASHBOARD_UPCOMING_MAX_DAYS,
                default: DASHBOARD_UPCOMING_DEFAULT_DAYS,
            },
        },
    };
}

const DESCRIPTION =
    "Resumen del solicitante en una sola llamada y en centavos enteros (objeto simple, sin `{ data }`). Solo lo suyo: cuentas, hogares de los que es miembro y contactos propios; ni el administrador global ve datos ajenos y no se acepta ningún id. " +
    "`accounts` usa la misma fórmula que el bloque `personal` de GET /reportes/balance. " +
    "`owes.month.totalInCents` es lo que vence en el mes civil actual: cada tarjeta con día de corte aporta `payableInCents` (lo que falta por pagar de su último estado cerrado, sin los cargos posteriores al corte) si la fecha límite de ese estado es de este mes o anterior (un estado vencido sin pagar sigue siendo deuda) o si no tiene fecha límite; una tarjeta sin día de corte, o con `payableInCents` null, aporta su saldo por pagar `max(saldo, 0)` con la regla anterior. Se suman `iOweInCents` de los hogares (sin fecha límite, exigible ya). Cambio de compatibilidad: antes cada tarjeta aportaba su saldo completo; `usedCreditInCents` y `totalDebtInCents` siguen dando el saldo completo y la reserva. " +
    "Cada tarjeta trae además el último estado cerrado (`statementCutOffDate`, `statementDueDate`, `daysUntilStatementDue`, `statementBalanceInCents`, `statementPaidInCents`, `payableInCents`, `unbilledInCents`; como GET /cuentas/cortes), todos null sin día de corte o si la franja de movimientos desborda el tope. " +
    "Cada tarjeta de `owes.cards` y cada elemento de `accounts.items` trae `owedToMeInCents` (lo que otras personas aún te deben de las deudas personales ACTIVE ligadas a la cuenta, pendiente hoy) y `ownShareInCents` (`max(0, totalDebtInCents - owedToMeInCents)` en tarjetas; `null` en débito y efectivo); son informativas, no cambian `usedCreditInCents`, `creditUtilizationPercent` ni `owes.month`, no se suman a `owed.*` y el cliente segmenta la barra de uso y suma la cabecera. " +
    "`owes.persons` y `owed.persons` son otro corte de los mismos importes por contraparte, no se suman al total del mes; el neto de una persona no compensa entre hogares, así que cada cifra coincide con GET /grupos/{id}/mi-parte de su hogar. `kind` USER es un co-miembro (`id` = userId) y CONTACT un contacto propio (`id` = contactId); no se fusionan. " +
    "Privacidad: `name` de un USER es solo `User.name` y solo si sigue siendo miembro de un hogar donde hay saldo con esa persona; si no, null. Nunca se devuelven correos ni roles. " +
    "`owed.personalDebtsInCents` es lo que resta de las deudas personales activas (GET /deudas-personales/resumen). `netInCents` = `owed.totalInCents` - `owes.month.totalInCents`: cifra orientativa (lo que le deben hoy contra lo que vence este mes). " +
    "`upcoming.items` ordena por fecha límite (CARD_PAYMENT, INSTALLMENT, RECURRING_PAYMENT y, al final y sin fecha, DEBT: las deudas de hogar y préstamos no tienen fecha límite en el modelo); vencidos hasta 30 días atrás siempre entran, máximo 50 y `truncated` lo avisa. " +
    "`owes.households` y `owed.households` incluyen a lo sumo los 20 hogares más antiguos del usuario (`householdsTruncated`). " +
    "`recentMovements` son los movimientos más recientes de todas sus cuentas (como GET /movimientos) y `monthMovements` los totales del mes civil actual. " +
    "No es una instantánea: los bloques son lecturas sin transacción común y `reconciled` es false si algún hogar no cuadró tras los reintentos. Solo lectura: no escribe, no emite eventos ni auditoría y no usa caché.";

export function dashboardOperations(): DocumentedOperation[] {
    return [
        {
            method: "get",
            path: "/tablero",
            operationId: "getDashboardSummary",
            tag: "Tablero",
            public: false,
            summary:
                "Tablero de resumen del usuario: cuentas, lo que debe, lo que le deben, movimientos y próximos pagos",
            description: DESCRIPTION,
            success: { status: 200, schema: "DashboardSummary", description: "Tablero del usuario", headers: NO_STORE },
            errors: [400, 401, 405],
            query: withBounds(toOpenApiSchema(dashboardQuerySchema)),
        },
    ];
}

export function dashboardSchemas(): Record<string, Json> {
    const conceptTotals = object({
        concept: { type: "string", enum: CONCEPTS },
        owedToMeInCents: CENTS,
        iOweInCents: CENTS,
        netInCents: SIGNED_CENTS,
        lineCount: { type: "integer", minimum: 0 },
    });
    const household = object({
        groupId: UUID,
        name: { type: "string" },
        owedToMeInCents: CENTS,
        iOweInCents: CENTS,
        netInCents: SIGNED_CENTS,
        members: {
            type: "array",
            items: object({ userId: UUID, name: nullable({ type: "string" }), netInCents: SIGNED_CENTS }),
        },
        byConcept: {
            type: "array",
            minItems: 4,
            maxItems: 4,
            items: { $ref: "#/components/schemas/DashboardConceptTotals" },
        },
    });
    const person = object({
        kind: { type: "string", enum: ["USER", "CONTACT"] },
        id: { ...UUID, description: "userId de un co-miembro o contactId de un contacto propio." },
        name: nullable({ type: "string" }),
        owedToMeInCents: CENTS,
        iOweInCents: CENTS,
        netInCents: SIGNED_CENTS,
        dueNowInCents: nullable({ type: "integer", minimum: 0, description: "Solo CONTACT: lo exigible ya." }),
        byConcept: {
            type: "array",
            minItems: 4,
            maxItems: 4,
            items: { $ref: "#/components/schemas/DashboardConceptTotals" },
        },
    });
    const card = object({
        accountId: UUID,
        name: { type: "string" },
        cutOffDay: nullable({ type: "integer" }),
        nextCutOffDate: nullable(CIVIL_DATE),
        daysUntilCutOff: nullable({ type: "integer" }),
        paymentDueDays: nullable({ type: "integer" }),
        currentPaymentDueDate: nullable(CIVIL_DATE),
        nextPaymentDueDate: nullable(CIVIL_DATE),
        daysUntilPaymentDue: nullable({ type: "integer" }),
        creditLimitInCents: nullable({ type: "integer" }),
        usedCreditInCents: CENTS,
        availableCreditInCents: nullable(SIGNED_CENTS),
        installmentDebtInCents: CENTS,
        totalDebtInCents: CENTS,
        installmentsDueAtCutOffInCents: CENTS,
        dueThisMonthInCents: {
            ...CENTS,
            description:
                "Lo que esta tarjeta aporta a owes.month: payableInCents si statementDueDate es de este mes o anterior (o no tiene fecha); 0 si el estado vence en un mes posterior. Sin día de corte o con payableInCents null, el saldo completo bajo la regla anterior.",
        },
        statementCutOffDate: nullable({ ...CIVIL_DATE, description: "Corte del último estado cerrado." }),
        statementDueDate: nullable({
            ...CIVIL_DATE,
            description: "Fecha límite del último estado cerrado; null sin paymentDueDays.",
        }),
        daysUntilStatementDue: nullable({
            type: "integer",
            description: "Días hasta statementDueDate; negativo si el estado ya venció.",
        }),
        statementBalanceInCents: nullable({ ...CENTS, description: "Saldo al corte del último estado cerrado." }),
        statementPaidInCents: nullable({
            ...CENTS,
            description: "Pagado del estado con transferencias hacia la tarjeta posteriores al corte.",
        }),
        payableInCents: nullable({
            ...CENTS,
            description:
                "Lo que falta por pagar del último estado cerrado, sin cargos posteriores al corte; nunca excede la deuda cargada.",
        }),
        unbilledInCents: nullable({
            ...CENTS,
            description:
                "Deuda cargada aún fuera de un estado cerrado: payableInCents + unbilledInCents = usedCreditInCents.",
        }),
        owedToMeInCents: {
            ...CENTS,
            description:
                "Lo que otras personas aún te deben de las deudas personales ACTIVE ligadas a esta cuenta (gastos, compras a plazos y préstamos de efectivo), lo pendiente hoy: suma de lo que resta de cada deuda; las liquidadas, las canceladas y las de otra cuenta, otro usuario u hogar no cuentan. Es informativo: no cambia ninguna otra cifra y no se suma a owed.*. Las lecturas no forman una instantánea.",
        },
        ownShareInCents: { ...CENTS, description: "max(0, totalDebtInCents - owedToMeInCents), con piso en 0." },
    });
    const upcomingItem = object({
        kind: { type: "string", enum: ["CARD_PAYMENT", "INSTALLMENT", "RECURRING_PAYMENT", "DEBT"] },
        sourceId: { ...UUID, description: "Tarjeta, compra a plazos, pago recurrente u hogar según la clase." },
        accountId: nullable(UUID),
        accountName: nullable({ type: "string" }),
        description: { type: "string" },
        dueDate: nullable(CIVIL_DATE),
        daysUntilDue: nullable({ type: "integer", description: "Negativo si está vencido; null sin fecha." }),
        overdue: { type: "boolean" },
        amountInCents: {
            ...CENTS,
            description:
                "Monto en centavos. En CARD_PAYMENT es payableInCents del último estado cerrado y dueDate su fecha límite (un estado en cero no genera item, y uno vencido sale con overdue); una tarjeta sin día de corte o con payableInCents null usa el saldo completo.",
        },
        installmentNumber: nullable({ type: "integer" }),
        totalInstallments: nullable({ type: "integer" }),
    });
    const accounts = object({
        assetsInCents: SIGNED_CENTS,
        creditUsedInCents: CENTS,
        creditBalanceInFavorInCents: CENTS,
        creditLimitInCents: CENTS,
        availableCreditInCents: SIGNED_CENTS,
        creditUtilizationPercent: nullable({ type: "number" }),
        installmentDebtInCents: CENTS,
        netWorthInCents: SIGNED_CENTS,
        byType: {
            type: "array",
            items: object({
                type: { type: "string", enum: ["DEBIT", "CASH", "CREDIT"] },
                count: { type: "integer", minimum: 1 },
                balanceInCents: { ...SIGNED_CENTS, description: "Para CREDIT es el crédito usado." },
            }),
        },
        items: {
            type: "array",
            items: object({
                id: UUID,
                name: { type: "string" },
                type: { type: "string", enum: ["DEBIT", "CASH", "CREDIT"] },
                balanceInCents: SIGNED_CENTS,
                creditLimitInCents: nullable({ type: "integer" }),
                usedCreditInCents: nullable({ type: "integer" }),
                availableCreditInCents: nullable(SIGNED_CENTS),
                owedToMeInCents: {
                    ...CENTS,
                    description:
                        "Lo que otras personas aún te deben de las deudas personales ACTIVE ligadas a esta cuenta (gastos, compras a plazos y préstamos de efectivo), lo pendiente hoy: suma de lo que resta de cada deuda; las liquidadas, las canceladas y las de otra cuenta, otro usuario u hogar no cuentan. Es informativo: no cambia ninguna otra cifra y no se suma a owed.*. Las lecturas no forman una instantánea.",
                },
                ownShareInCents: nullable({
                    ...CENTS,
                    description:
                        "Tu parte de la deuda de la tarjeta: max(0, totalDebtInCents - owedToMeInCents), con piso en 0. null en DEBIT y CASH: no hay parte propia ni se resta el saldo.",
                }),
            }),
        },
    });
    return {
        DashboardConceptTotals: conceptTotals,
        DashboardHousehold: household,
        DashboardPerson: person,
        DashboardCard: card,
        DashboardUpcomingItem: upcomingItem,
        DashboardAccounts: accounts,
        DashboardSummary: object({
            generatedAt: { type: "string", format: "date-time" },
            today: CIVIL_DATE,
            month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
            accounts: { $ref: "#/components/schemas/DashboardAccounts" },
            owes: object({
                month: object({
                    month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
                    cardsInCents: {
                        ...CENTS,
                        description:
                            "Suma de dueThisMonthInCents de las tarjetas: lo que falta por pagar de sus estados cerrados.",
                    },
                    householdsInCents: CENTS,
                    totalInCents: {
                        ...CENTS,
                        description: "cardsInCents + householdsInCents.",
                    },
                }),
                cards: { type: "array", items: { $ref: "#/components/schemas/DashboardCard" } },
                households: { type: "array", items: { $ref: "#/components/schemas/DashboardHousehold" } },
                householdsTruncated: { type: "boolean" },
                persons: { type: "array", items: { $ref: "#/components/schemas/DashboardPerson" } },
            }),
            owed: object({
                totalInCents: CENTS,
                householdsInCents: CENTS,
                personalDebtsInCents: CENTS,
                households: { type: "array", items: { $ref: "#/components/schemas/DashboardHousehold" } },
                householdsTruncated: { type: "boolean" },
                persons: { type: "array", items: { $ref: "#/components/schemas/DashboardPerson" } },
            }),
            netInCents: {
                ...SIGNED_CENTS,
                description: "owed.totalInCents - owes.month.totalInCents; cifra orientativa.",
            },
            upcoming: object({
                windowDays: { type: "integer" },
                items: { type: "array", maxItems: 50, items: { $ref: "#/components/schemas/DashboardUpcomingItem" } },
                truncated: { type: "boolean" },
            }),
            recentMovements: { type: "array", items: { $ref: "#/components/schemas/GlobalMovement" } },
            monthMovements: { $ref: "#/components/schemas/MovementTotals" },
            reconciled: { type: "boolean" },
        }),
    };
}
