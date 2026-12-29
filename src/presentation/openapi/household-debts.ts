import { IDEMPOTENCY_KEY_PATTERN } from "../schemas/personal-debt-schemas.js";
import {
    collectHouseholdDebtSchema,
    createHouseholdDebtSchema,
    disputeHouseholdDebtSchema,
    emptyHouseholdDebtActionSchema,
    householdDebtCollectionListQuerySchema,
    householdDebtDueDateSchema,
    householdDebtListQuerySchema,
    householdDebtSummaryQuerySchema,
    resolveHouseholdDebtDisputeSchema,
} from "../schemas/household-debt-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const CENTS = { type: "integer", minimum: 0 };

function object(props: Record<string, Json>, optional: readonly string[] = []): Json {
    return {
        type: "object",
        required: Object.keys(props).filter((key) => !optional.includes(key)),
        properties: props,
    };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: las deudas son privadas de sus partes y cambian con cada operación.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const REPLAY_HEADERS: Json = {
    ...NO_STORE,
    "Idempotent-Replayed": {
        description: "Solo en la repetición de una petición con la misma Idempotency-Key (200): `true`.",
        schema: { type: "string", enum: ["true"] },
    },
};

const IDEMPOTENCY_HEADER = [
    {
        name: "Idempotency-Key",
        description:
            "Opcional, 8-64 caracteres [A-Za-z0-9_-]. Misma clave y mismo cuerpo repiten el resultado con 200 y `Idempotent-Replayed: true` sin nuevos efectos; la misma clave con otro cuerpo responde 409; una clave inválida, 400. La clave es por usuario.",
        schema: { type: "string", pattern: IDEMPOTENCY_KEY_PATTERN.source, example: "deuda-hogar-0001" },
    },
];

const VISIBILITY_NOTE =
    "Solo la ven el acreedor, el deudor y los gestores del hogar (sus administradores del hogar). Un miembro que no la ve recibe 404, igual que si no existiera o su id estuviera mal formado; quien no pertenece al hogar recibe 403.";

const BASE = "/deudas-hogar";

export function householdDebtOperations(): DocumentedOperation[] {
    const common = { tag: "DeudasHogar", public: false } as const;
    return [
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createHouseholdDebt",
            summary: "Registrar una deuda de un miembro por un gasto del hogar",
            description: `\`source.type\`: NEW_EXPENSE (crea el gasto, pagado por el solicitante o por \`paidBy\` si es gestor, y la deuda en una sola transacción; la deuda no supera \`spentInCents\`) o EXPENSE (gasto existente del hogar cuyo pagador es el acreedor; la deuda cabe en el monto menos las participaciones ajenas al pagador y las deudas no anuladas). El gasto cuenta íntegro para su pagador en reportes. La deuda suma al saldo cruzado entre acreedor y deudor. Deudor repetido sobre el gasto, capacidad agotada y superar 200 deudas abiertas por hogar o 100 por acreedor responden 409; hogar, gasto o deudor inexistentes, deudor igual al acreedor o monto mayor al gasto, 422. Un lector no puede escribir. \`dueDate\` es opcional y no puede ser anterior a hoy en la zona de quien registra (400). La repetición idempotente responde 200.`,
            success: { status: 201, schema: "HouseholdDebt", description: "Deuda creada", headers: NO_STORE },
            replay: { status: 200, description: "Repetición idempotente: la deuda ya creada", headers: REPLAY_HEADERS },
            errors: [400, 401, 403, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateHouseholdDebtRequest" },
            headerParams: IDEMPOTENCY_HEADER,
        },
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listHouseholdDebts",
            summary: "Listar las deudas del hogar visibles para el solicitante",
            description: `Requiere \`grupo\`. Devuelve solo las deudas visibles (propias como acreedor o deudor; todas para gestores). Filtros: \`estado\`, \`rol\` (acreedor o deudor), \`deudorId\`, \`acreedorId\`, \`gastoId\` y \`desde\`/\`hasta\` (fecha de creación, AAAA-MM-DD, ambos días incluidos). \`sortBy\` admite createdAt (por omisión, descendente), amountInCents y remainingInCents, con desempate por id.`,
            success: { status: 200, schema: "HouseholdDebtPage", description: "Página de deudas", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(householdDebtListQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/resumen`,
            operationId: "getHouseholdDebtSummary",
            summary: "Resumen de lo que me deben y lo que debo en el hogar",
            description:
                "Solo deudas ACTIVE y DISPUTED del solicitante, ordenadas por monto absoluto por persona (desempate por id). Requiere `grupo`; no admite otros parámetros.",
            success: { status: 200, schema: "HouseholdDebtSummary", description: "Resumen", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(householdDebtSummaryQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getHouseholdDebt",
            summary: "Consultar una deuda del hogar",
            description: VISIBILITY_NOTE,
            success: { status: 200, schema: "HouseholdDebt", description: "Deuda", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/cobros`,
            operationId: "listHouseholdDebtCollections",
            summary: "Listar los cobros de una deuda, los más recientes primero",
            description: VISIBILITY_NOTE,
            success: {
                status: 200,
                schema: "HouseholdDebtCollectionPage",
                description: "Página de cobros",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(householdDebtCollectionListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/cobros`,
            operationId: "registerHouseholdDebtCollection",
            summary: "Registrar un cobro del acreedor",
            description: `Lo registra el acreedor o un gestor. Resta del saldo cruzado y liquida la deuda (SETTLED) cuando el saldo llega a 0. Un cobro mayor al saldo, sobre una deuda no activa (liquidada, anulada o en disputa) o más allá de 100 cobros responde 409. El deudor recibe 403. ${VISIBILITY_NOTE} La repetición idempotente responde 200.`,
            success: {
                status: 201,
                schema: "HouseholdDebtCollectionResult",
                description: "Cobro registrado",
                headers: NO_STORE,
            },
            replay: {
                status: 200,
                description: "Repetición idempotente: el cobro ya registrado",
                headers: REPLAY_HEADERS,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CollectHouseholdDebtRequest" },
            headerParams: IDEMPOTENCY_HEADER,
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/disputar`,
            operationId: "disputeHouseholdDebt",
            summary: "Disputar una deuda (solo el deudor)",
            description: `ACTIVE pasa a DISPUTED con el motivo. La disputa no cambia el saldo cruzado. Con cobros previos se permite. Tras un KEEP no se puede disputar de nuevo (409). ${VISIBILITY_NOTE}`,
            success: { status: 200, schema: "HouseholdDebt", description: "Deuda en disputa", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/DisputeHouseholdDebtRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/retirar-disputa`,
            operationId: "withdrawHouseholdDebtDispute",
            summary: "Retirar la disputa (solo el deudor)",
            description: `DISPUTED vuelve a ACTIVE y se puede disputar otra vez. ${VISIBILITY_NOTE}`,
            success: { status: 200, schema: "HouseholdDebt", description: "Disputa retirada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyHouseholdDebtActionRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/resolver-disputa`,
            operationId: "resolveHouseholdDebtDispute",
            summary: "Resolver una disputa (acreedor o gestor)",
            description: `KEEP devuelve la deuda a ACTIVE y el deudor ya no puede disputar de nuevo. CANCEL la anula y revierte todo su monto del saldo cruzado; con cobros previos responde 409. ${VISIBILITY_NOTE}`,
            success: { status: 200, schema: "HouseholdDebt", description: "Disputa resuelta", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/ResolveHouseholdDebtDisputeRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/anular`,
            operationId: "cancelHouseholdDebt",
            summary: "Anular una deuda sin cobros (acreedor o gestor)",
            description: `ACTIVE o DISPUTED pasa a CANCELLED y se revierte todo el monto del saldo cruzado; el gasto de origen no cambia. Con cobros, liquidada o ya anulada responde 409. El deudor recibe 403. ${VISIBILITY_NOTE}`,
            success: { status: 200, schema: "HouseholdDebt", description: "Deuda anulada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyHouseholdDebtActionRequest" },
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}/vencimiento`,
            operationId: "setHouseholdDebtDueDate",
            summary: "Fijar, cambiar o quitar la fecha de vencimiento (acreedor o gestor)",
            description: `\`dueDate\` (\`YYYY-MM-DD\`, hoy o posterior en tu zona) o \`null\` para quitarla. No cambia saldos ni notifica al momento; alimenta los recordatorios. Una deuda saldada o anulada responde 409. El deudor y los lectores reciben 403. ${VISIBILITY_NOTE}`,
            success: { status: 200, schema: "HouseholdDebt", description: "Deuda actualizada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SetHouseholdDebtDueDateRequest" },
        },
    ];
}

export function householdDebtSchemas(): Record<string, Json> {
    const page = (item: string): Json =>
        object({
            data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        });
    return {
        HouseholdDebt: object({
            id: UUID,
            groupId: UUID,
            role: { type: "string", enum: ["creditor", "debtor", "manager"] },
            status: { type: "string", enum: ["ACTIVE", "DISPUTED", "SETTLED", "CANCELLED"] },
            concept: { type: "string" },
            notes: { type: "string", nullable: true },
            amountInCents: { type: "integer", minimum: 1 },
            collectedInCents: CENTS,
            remainingInCents: CENTS,
            creditorUserId: UUID,
            debtorUserId: UUID,
            expenseId: UUID,
            dueDate: { type: "string", format: "date", nullable: true },
            dispute: {
                ...object({
                    reason: { type: "string" },
                    openedAt: DATE_TIME,
                    resolution: { type: "string", enum: ["OPEN", "WITHDRAWN", "KEPT"] },
                }),
                nullable: true,
            },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
            settledAt: { ...DATE_TIME, nullable: true },
            cancelledAt: { ...DATE_TIME, nullable: true },
        }),
        HouseholdDebtPage: page("HouseholdDebt"),
        HouseholdDebtCollection: object({
            id: UUID,
            debtId: UUID,
            amountInCents: { type: "integer", minimum: 1 },
            remainingAfterInCents: CENTS,
            collectedBy: UUID,
            createdAt: DATE_TIME,
        }),
        HouseholdDebtCollectionPage: page("HouseholdDebtCollection"),
        HouseholdDebtCollectionResult: object({
            collection: { $ref: "#/components/schemas/HouseholdDebtCollection" },
            debt: { $ref: "#/components/schemas/HouseholdDebt" },
        }),
        HouseholdDebtSummary: object({
            owedToMeInCents: CENTS,
            iOweInCents: CENTS,
            owedToMeCount: { type: "integer" },
            iOweCount: { type: "integer" },
            byPerson: {
                type: "array",
                items: object({
                    userId: UUID,
                    owedToMeInCents: CENTS,
                    iOweInCents: CENTS,
                    disputedInCents: CENTS,
                }),
            },
            disputedInCents: CENTS,
        }),
        CreateHouseholdDebtRequest: toOpenApiSchema(createHouseholdDebtSchema),
        SetHouseholdDebtDueDateRequest: toOpenApiSchema(householdDebtDueDateSchema),
        CollectHouseholdDebtRequest: toOpenApiSchema(collectHouseholdDebtSchema),
        DisputeHouseholdDebtRequest: toOpenApiSchema(disputeHouseholdDebtSchema),
        ResolveHouseholdDebtDisputeRequest: toOpenApiSchema(resolveHouseholdDebtDisputeSchema),
        EmptyHouseholdDebtActionRequest: toOpenApiSchema(emptyHouseholdDebtActionSchema),
    };
}
