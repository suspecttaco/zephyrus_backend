import { CATEGORY_ASSIGNMENT_NOTE } from "./personal-category.js";
import {
    createPersonalDebtSchema,
    personalDebtListQuerySchema,
    collectContactDebtsSchema,
    collectionListQuerySchema,
    registerCollectionSchema,
    cancelDebtSchema,
    IDEMPOTENCY_KEY_PATTERN,
    personalDebtDueDateSchema,
} from "../schemas/personal-debt-schemas.js";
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
        description: "Siempre no-store: las deudas son personales y cambian con cada operación.",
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
        description: `Opcional, 8-64 caracteres [A-Za-z0-9_-]. Misma clave y mismo cuerpo repiten el resultado con 200 y \`Idempotent-Replayed: true\` sin nuevos efectos; el mismo cuerpo con otra clave crea otro recurso; la misma clave con otro cuerpo responde 409; una clave inválida, 400.`,
        schema: { type: "string", pattern: IDEMPOTENCY_KEY_PATTERN.source, example: "deuda-2026-0001" },
    },
];

const NOT_FOUND_NOTE =
    "Una deuda, cobro, contacto, cuenta, movimiento o compra ajenos, inexistentes o con id mal formado responden igual (404), también al administrador del sistema.";

const BASE = "/deudas-personales";

export function personalDebtOperations(): DocumentedOperation[] {
    const common = { tag: "DeudasPersonales", public: false } as const;
    return [
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createPersonalDebt",
            summary:
                "Registrar una deuda de un contacto: desde un gasto, una compra a plazos o un préstamo de efectivo",
            description: `\`source.type\`: MOVEMENT (gasto propio existente; varias deudas por movimiento, una por contacto, hasta el monto del gasto), NEW_EXPENSE (crea el gasto y la deuda en una sola transacción; el monto de la deuda no supera \`spentInCents\`), INSTALLMENT_PURCHASE (parte del contacto de una compra a plazos activa, repartida en cuotas) y CASH_LOAN (préstamo de efectivo: sale de una cuenta DEBIT o CASH propia como movimiento sin categoría que no cuenta como gasto). El acreedor necesita al menos una cuenta DEBIT o CASH (422 si no; un préstamo desde una tarjeta CREDIT también responde 422). El saldo insuficiente responde 409 \`insufficient_funds\` (con \`details[0].availableInCents\`); contacto archivado, exceso sobre el movimiento o la compra, y superar 500 deudas abiertas responden 409. \`dueDate\` es opcional y no puede ser anterior a hoy en la zona de quien registra (400); la repetición idempotente no se rechaza por fecha pasada. La repetición idempotente responde 200. En NEW_EXPENSE: ${CATEGORY_ASSIGNMENT_NOTE} ${NOT_FOUND_NOTE}`,
            success: { status: 201, schema: "PersonalDebt", description: "Deuda creada", headers: NO_STORE },
            replay: { status: 200, description: "Repetición idempotente: la deuda ya creada", headers: REPLAY_HEADERS },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreatePersonalDebtRequest" },
            headerParams: IDEMPOTENCY_HEADER,
        },
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listPersonalDebts",
            summary: "Listar las deudas del acreedor autenticado",
            description:
                "Solo las propias. Filtros: `estado`, `contactId`, `cuentaId` y `desde`/`hasta` (fecha de la deuda, AAAA-MM-DD, ambos días incluidos). `sortBy` admite createdAt (por omisión, descendente), date, amountInCents y remainingInCents, con desempate por id.",
            success: { status: 200, schema: "PersonalDebtPage", description: "Página de deudas", headers: NO_STORE },
            errors: [400, 401, 404, 405],
            query: toOpenApiSchema(personalDebtListQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/resumen`,
            operationId: "getPersonalDebtSummary",
            summary: "Resumen de quién me debe, por persona, cuenta y conceptos",
            description:
                "Solo deudas ACTIVE, ordenadas por saldo descendente (desempate por nombre e id). Hasta 50 conceptos por contacto; `conceptsTruncated: true` aparece solo si hay más. No admite parámetros.",
            success: { status: 200, schema: "PersonalDebtSummary", description: "Resumen", headers: NO_STORE },
            errors: [400, 401, 405],
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getPersonalDebt",
            summary: "Consultar una deuda propia",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "PersonalDebt", description: "Deuda", headers: NO_STORE },
            errors: [400, 401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/cobros`,
            operationId: "listDebtCollections",
            summary: "Listar los cobros de una deuda propia, los más recientes primero",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "DebtCollectionPage", description: "Página de cobros", headers: NO_STORE },
            errors: [400, 401, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(collectionListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/cobros`,
            operationId: "registerDebtCollection",
            summary: "Registrar un cobro: ingresa a una cuenta DEBIT o CASH propia",
            description: `Crea el cobro y un INCOME enlazado (no cuenta como ingreso en los reportes) y liquida la deuda si el saldo llega a 0. Sin \`accountId\` el destino es la cuenta de la deuda si es DEBIT o CASH, o la única DEBIT/CASH del acreedor; con varias y sin \`accountId\` responde 400 con \`details\` por campo. Una cuenta CREDIT responde 422; si el acreedor ya no tiene ninguna DEBIT/CASH, 422 sin escribir nada. Deuda liquidada o anulada, exceso del saldo y más de 200 cobros responden 409. La repetición idempotente responde 200. ${NOT_FOUND_NOTE}`,
            success: {
                status: 201,
                schema: "DebtCollectionResult",
                description: "Cobro registrado",
                headers: NO_STORE,
            },
            replay: {
                status: 200,
                description: "Repetición idempotente: el cobro ya registrado",
                headers: REPLAY_HEADERS,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/RegisterDebtCollectionRequest" },
            headerParams: IDEMPOTENCY_HEADER,
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/anular`,
            operationId: "cancelPersonalDebt",
            summary: "Anular una deuda propia sin cobros",
            description: `El gasto del acreedor no cambia; la deuda deja de contar como por cobrar. Con cobros, ya liquidada o ya anulada responde 409; un préstamo de efectivo no se anula (409): se corrige cobrando. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "PersonalDebt", description: "Deuda anulada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CancelPersonalDebtRequest" },
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}/vencimiento`,
            operationId: "setPersonalDebtDueDate",
            summary: "Fijar, cambiar o quitar la fecha de vencimiento (solo el acreedor)",
            description: `\`dueDate\` (\`YYYY-MM-DD\`, hoy o posterior en tu zona) o \`null\` para quitarla. Alimenta los recordatorios de deudas. Una deuda saldada o anulada responde 409. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "PersonalDebt", description: "Deuda actualizada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SetPersonalDebtDueDateRequest" },
        },
        {
            ...common,
            method: "get",
            path: "/contactos/{id}/por-cobrar",
            operationId: "getContactReceivable",
            summary: "Consultar lo cobrable de un contacto, por cuenta de origen",
            description: `Solo deudas ACTIVE propias de ese contacto, sin paginar. \`debts\` viene en el orden en que se reparte un cobro agrupado: primero las vencidas (por \`dueDate\`), después las demás por fecha; \`byAccount\` va por saldo descendente. \`dueNowInCents\` es lo exigible hoy. Cada \`snapshot\` (global y por cuenta) identifica el estado de su alcance y se devuelve al cobrar. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "ContactReceivable", description: "Lo cobrable", headers: NO_STORE },
            errors: [400, 401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: "/contactos/{id}/cobros",
            operationId: "collectContactDebts",
            summary: "Cobrar de una vez las deudas de un contacto, todas o las de una cuenta",
            description: `Operación atómica. Con \`creditorAccountId\` el alcance son las deudas originadas en esa cuenta; sin él, todas. \`snapshot\` es el del alcance leído en \`por-cobrar\`. El monto (hasta el saldo del alcance) cubre primero lo exigible de todas las deudas y después las cuotas futuras; cada deuda que recibe dinero genera un cobro y un INCOME en \`accountId\` (DEBIT o CASH propia; CREDIT responde 422). Cuenta como una sola escritura del cupo diario. Responde 409 con \`details[0].reason\`: \`debts_changed\`, \`nothing_to_collect\`, \`amount_exceeds_balance\` o \`too_many_debts\` (más de 100 deudas con dinero, en \`limit\`); \`limit_reached\` si una deuda ya tiene 200 cobros; y 409 si la \`Idempotency-Key\` se usó con otro cuerpo u otro contacto. En ningún rechazo queda efecto alguno. La repetición idempotente responde 200. ${NOT_FOUND_NOTE}`,
            success: {
                status: 201,
                schema: "ContactCollectionResult",
                description: "Cobros registrados",
                headers: NO_STORE,
            },
            replay: {
                status: 200,
                description: "Repetición idempotente: los cobros ya registrados",
                headers: REPLAY_HEADERS,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CollectContactDebtsRequest" },
            headerParams: IDEMPOTENCY_HEADER,
        },
    ];
}

export function personalDebtSchemas(): Record<string, Json> {
    const page = (item: string): Json =>
        object({
            data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        });
    const installment = object({
        number: { type: "integer", minimum: 1 },
        amountInCents: CENTS,
        collectedInCents: CENTS,
        due: { type: "boolean" },
    });
    const totals = {
        remainingInCents: CENTS,
        dueNowInCents: CENTS,
        count: { type: "integer", minimum: 0 },
        snapshot: { type: "string", pattern: "^[0-9a-f]{64}$" },
    };
    return {
        ContactReceivable: object({
            contactId: UUID,
            contactName: { type: "string" },
            ...totals,
            maxDebtsPerCollection: { type: "integer", minimum: 1 },
            byAccount: {
                type: "array",
                items: object({ accountId: UUID, accountName: { type: "string" }, ...totals }),
            },
            debts: {
                type: "array",
                items: object({
                    debtId: UUID,
                    accountId: UUID,
                    concept: { type: "string" },
                    date: DATE_TIME,
                    dueDate: { type: "string", format: "date", nullable: true },
                    overdue: { type: "boolean" },
                    remainingInCents: CENTS,
                    dueNowInCents: CENTS,
                }),
            },
        }),
        ContactCollectionResult: object({
            accountId: UUID,
            amountInCents: { type: "integer", minimum: 1 },
            collections: { type: "array", items: { $ref: "#/components/schemas/DebtCollection" } },
            debts: { type: "array", items: { $ref: "#/components/schemas/PersonalDebt" } },
        }),
        CollectContactDebtsRequest: toOpenApiSchema(collectContactDebtsSchema),
        PersonalDebt: object(
            {
                id: UUID,
                status: { type: "string", enum: ["ACTIVE", "SETTLED", "CANCELLED"] },
                concept: { type: "string" },
                amountInCents: { type: "integer", minimum: 1 },
                collectedInCents: CENTS,
                remainingInCents: CENTS,
                dueNowInCents: CENTS,
                date: DATE_TIME,
                dueDate: { type: "string", format: "date", nullable: true },
                contact: object({ id: UUID, name: { type: "string" } }),
                account: object({ id: UUID, name: { type: "string" } }),
                source: object(
                    {
                        type: { type: "string", enum: ["MOVEMENT", "INSTALLMENT_PURCHASE", "CASH_LOAN"] },
                        movementId: UUID,
                        installmentPurchaseId: UUID,
                    },
                    ["movementId", "installmentPurchaseId"],
                ),
                installments: { type: "array", items: installment },
                cancelReason: { type: "string", enum: ["CREDITOR", "PURCHASE_CANCELLED"] },
                collectedBeforeCancelInCents: CENTS,
                createdAt: DATE_TIME,
                updatedAt: DATE_TIME,
            },
            ["installments", "cancelReason", "collectedBeforeCancelInCents"],
        ),
        PersonalDebtPage: page("PersonalDebt"),
        DebtCollection: object({
            id: UUID,
            debtId: UUID,
            amountInCents: { type: "integer", minimum: 1 },
            accountId: UUID,
            movementId: { ...UUID, nullable: true },
            note: { type: "string", nullable: true },
            createdAt: DATE_TIME,
        }),
        DebtCollectionPage: page("DebtCollection"),
        DebtCollectionResult: object({
            collection: { $ref: "#/components/schemas/DebtCollection" },
            debt: { $ref: "#/components/schemas/PersonalDebt" },
        }),
        PersonalDebtSummary: object({
            totalRemainingInCents: CENTS,
            dueNowInCents: CENTS,
            count: { type: "integer" },
            byContact: {
                type: "array",
                items: object(
                    {
                        contactId: UUID,
                        contactName: { type: "string" },
                        remainingInCents: CENTS,
                        dueNowInCents: CENTS,
                        count: { type: "integer" },
                        byAccount: {
                            type: "array",
                            items: object({
                                accountId: UUID,
                                accountName: { type: "string" },
                                remainingInCents: CENTS,
                            }),
                        },
                        concepts: {
                            type: "array",
                            items: object({ debtId: UUID, concept: { type: "string" }, remainingInCents: CENTS }),
                        },
                        conceptsTruncated: { type: "boolean", enum: [true] },
                    },
                    ["conceptsTruncated"],
                ),
            },
        }),
        CreatePersonalDebtRequest: toOpenApiSchema(createPersonalDebtSchema),
        SetPersonalDebtDueDateRequest: toOpenApiSchema(personalDebtDueDateSchema),
        RegisterDebtCollectionRequest: toOpenApiSchema(registerCollectionSchema),
        CancelPersonalDebtRequest: toOpenApiSchema(cancelDebtSchema),
    };
}
