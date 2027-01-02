import { createRequire } from "node:module";
import { z } from "zod";
import { GroupRole, SettlementStatus, UserRole } from "../../domain/enums.js";
import { ERROR_MESSAGES } from "../http.js";
import {
    ACCOUNT_DELETION_BLOCK_REASONS,
    ACCOUNT_REJECTION_REASONS,
    EXPENSE_REJECTION_REASONS,
    LIMITED_RESOURCES,
    CATEGORY_CONFLICT_REASONS,
    INSTALLMENT_EDIT_CONFLICT_REASONS,
    BULK_COLLECTION_CONFLICT_REASONS,
    RELEASE_NOTE_CONFLICT_REASONS,
} from "../../domain/errors.js";
import { IDEMPOTENCY_KEY_PATTERN } from "../schemas/personal-debt-schemas.js";
import { REQUEST_ID_PATTERN } from "../../application/logging/request-scope.js";
import {
    PASSWORD_MAX_BYTES,
    PASSWORD_MIN_BYTES,
    loginRequestSchema,
    logoutSchema,
    refreshSchema,
    registerRequestSchema,
    revokeSchema,
} from "../schemas/auth-schemas.js";
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, MAX_PAGE } from "../schemas/query-schemas.js";
import { categoryListQuerySchema } from "../schemas/category-schemas.js";
import {
    createExpenseSchema,
    expenseListQuerySchema,
    splitExpenseSchema,
    updateExpenseSchema,
} from "../schemas/expense-schemas.js";
import {
    createGroupSchema,
    groupListQuerySchema,
    ledgerQuerySchema,
    updateGroupSchema,
    updateMemberSchema,
} from "../schemas/group-schemas.js";
import {
    createParticipationSchema,
    participationListQuerySchema,
    updateParticipationSchema,
} from "../schemas/participation-schemas.js";
import {
    createSettlementSchema,
    settleDebtSchema,
    settlementListQuerySchema,
    settlementStatusChangeSchema,
    settlementTransitionSchema,
    updateSettlementSchema,
} from "../schemas/settlement-schemas.js";
import { allMovementsOperations, allMovementsSchemas } from "./all-movements.js";
import { dashboardOperations, dashboardSchemas } from "./dashboard.js";
import { auditOperations, auditSchemas } from "./audit.js";
import { eventOperations, eventSchemas } from "./events.js";
import { investmentOperations, investmentSchemas } from "./investments.js";
import { loanOperations, loanSchemas } from "./loans.js";
import { notificationOperations, notificationSchemas } from "./notifications.js";
import { installmentPurchaseOperations, installmentPurchaseSchemas } from "./installment-purchases.js";
import { personalFinanceOperations, personalFinanceSchemas } from "./personal-finance.js";
import { contactOperations, contactSchemas } from "./contacts.js";
import { feedbackOperations, feedbackSchemas } from "./feedback.js";
import { releaseNoteOperations, releaseNoteSchemas } from "./release-notes.js";
import { invitationOperations, invitationSchemas } from "./invitations.js";
import { categoryOperations, scopedCategorySchemas } from "./categories.js";
import { limitsOperations, limitsSchemas } from "./limits.js";
import { supportOperations, supportSchemas } from "./support.js";
import { recurringPaymentOperations, recurringPaymentSchemas } from "./recurring-payments.js";
import { userPreferencesOperations, userPreferencesSchemas } from "./user-preferences.js";
import { householdDebtOperations, householdDebtSchemas } from "./household-debts.js";
import { myShareOperations, myShareSchemas } from "./my-share.js";
import { personalDebtOperations, personalDebtSchemas } from "./personal-debts.js";
import { shoppingListOperations, shoppingListSchemas } from "./shopping-lists.js";
import { projectionOperations, projectionSchemas } from "./projections.js";
import { reportOperations, reportSchemas } from "./reports.js";
import { SETTLEMENT_TRANSITION_ROUTES } from "../routes/settlement-routes.js";
import { budgetListQuerySchema, createBudgetSchema } from "../schemas/budget-schemas.js";
import {
    accountDeletionSchema,
    changeCodeSchema,
    changePasswordSchema,
    emailConfirmationSchema,
    emailVerificationRequestSchema,
    googleLinkSchema,
    googleUnlinkSchema,
    passwordRecoverySchema,
    passwordResetSchema,
} from "../schemas/auth-schemas.js";
import { createUserSchema, updateUserSchema } from "../schemas/user-crud-schemas.js";
import { changeUserRoleSchema, userListQuerySchema } from "../schemas/user-schemas.js";

type Json = Record<string, unknown>;

export interface OpenApiDocument {
    openapi: "3.0.3";
    info: { title: string; version: string; description: string };
    servers: { url: string }[];
    tags: { name: string; description: string }[];
    paths: Record<string, Json>;
    components: {
        securitySchemes: Json;
        schemas: Record<string, Json>;
        responses: Record<string, Json>;
        headers: Record<string, Json>;
    };
}

export type OperationTag =
    | "Salud"
    | "Autenticación"
    | "Usuarios"
    | "Hogares"
    | "Miembros"
    | "Invitaciones"
    | "Categorías"
    | "Cuentas"
    | "Movimientos"
    | "Tablero"
    | "Compras a meses"
    | "Gastos"
    | "Participaciones"
    | "Liquidaciones"
    | "Prestamos"
    | "Inversiones"
    | "Listas de compras"
    | "Contactos"
    | "Comentarios"
    | "Novedades"
    | "Límites"
    | "Soporte"
    | "DeudasPersonales"
    | "DeudasHogar"
    | "PagosRecurrentes"
    | "Presupuestos"
    | "Notificaciones"
    | "Eventos"
    | "Auditoría"
    | "Reportes"
    | "Tiempo real";

export interface DocumentedOperation {
    method: "get" | "post" | "put" | "patch" | "delete";
    path: string;
    operationId: string;
    tag: OperationTag;
    summary: string;
    description?: string;
    public: boolean;
    // Ruta publica con credencial propia (METRICS_TOKEN): no acepta el JWT de usuario.
    metricsToken?: boolean;
    success: {
        status: 101 | 200 | 201 | 202 | 204 | 303;
        schema?: string;
        binary?: { contentType: string };
        text?: { contentType: string };
        description: string;
        headers?: Json;
    };
    // Segundo éxito con el mismo esquema, si lo hay (p. ej. la repetición idempotente, 200 junto al 201 original).
    replay?: { status: 200 | 204; description: string; headers?: Json };
    errors: readonly number[];
    pathParams?: readonly string[];
    // Cabeceras de petición opcionales documentadas (p. ej. Idempotency-Key).
    headerParams?: readonly { name: string; description: string; schema: Json }[];
    query?: Json;
    body?: Json;
}

const require = createRequire(import.meta.url);

export function toOpenApiSchema(schema: z.ZodType): Json {
    const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, {
        target: "openapi-3.0",
        io: "input",
        unrepresentable: "any",
    }) as Json;
    return rest;
}

function properties(schema: Json): Record<string, Json> {
    return schema.properties as Record<string, Json>;
}

function buildRegisterBody(): Json {
    const schema = toOpenApiSchema(registerRequestSchema);
    const props = properties(schema);
    props.email = { ...props.email, format: "email", example: "ana@example.com" };
    props.password = {
        ...props.password,
        type: "string",
        minLength: PASSWORD_MIN_BYTES,
        maxLength: PASSWORD_MAX_BYTES,
        description: `Entre ${String(PASSWORD_MIN_BYTES)} y ${String(PASSWORD_MAX_BYTES)} bytes (no caracteres), con al menos una letra y un dígito.`,
        example: "ejemplo-1234",
    };
    return schema;
}

function buildRefreshBody(schema: z.ZodType): Json {
    const body = toOpenApiSchema(schema);
    properties(body).refreshToken = {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{43}$",
        description:
            "Refresh token opaco de 43 caracteres. Opcional si la sesión viaja en la cookie zx_refresh; si llegan ambos responde 400, y una cookie con forma inválida también.",
    };
    return body;
}

function buildLoginBody(): Json {
    const schema = toOpenApiSchema(loginRequestSchema);
    const props = properties(schema);
    props.email = { ...props.email, format: "email", example: "ana@example.com" };
    props.password = {
        ...props.password,
        type: "string",
        minLength: 1,
        maxLength: PASSWORD_MAX_BYTES,
        description: `Hasta ${String(PASSWORD_MAX_BYTES)} bytes.`,
        example: "ejemplo-1234",
    };
    return schema;
}

const QUERY_DESCRIPTIONS: Record<string, string> = {
    grupo: "Identificador (UUID) del hogar.",
    categoria: "Identificador (UUID) de la categoría de gasto.",
    mes: "Mes en la zona del usuario (`timeZone` de sus preferencias; `America/Mexico_City` por defecto): AAAA-MM, o 1 a 12 (año en curso). Incompatible con from y to.",
    pendiente:
        "true: liquidaciones sin verificar ni cancelar; false: verificadas o canceladas. Incompatible con status.",
    sortBy: "Campo de ordenamiento.",
    order: "Dirección del ordenamiento: ASC o DESC.",
    from: "Inicio del rango de fechas (incluido), ISO 8601 con zona.",
    to: "Fin del rango de fechas (excluido), ISO 8601 con zona.",
    type: "Tipo de movimiento: INCOME, EXPENSE o TRANSFER.",
    category: "Categoría personal: código predeterminado o uuid de una propia (GET /categorias).",
    leida: "true: solo las leídas; false: solo las no leídas.",
    tipo: "Tipo (del catálogo del recurso).",
    agregado: "Agregado al que pertenece el evento.",
    agregadoId: "Identificador (UUID) del agregado del evento.",
    actor: "Identificador (UUID) del usuario responsable.",
    entidad: "Entidad afectada (uno de los diez agregados o auth, access y security).",
    entidadId: "Identificador (UUID) de la entidad afectada.",
    accion: "Acción auditada (uno de los 31 tipos de dominio o de las 16 acciones de seguridad).",
    resultado: "Resultado del asiento: success, failure, denied, throttled o suppressed (success en los de dominio).",
};

function buildListParameters(query: Json): Json[] {
    const props = properties(query);
    const required = (query.required as string[] | undefined) ?? [];
    // Un listado con límites propios los declara ya como entero y se respeta; el resto hereda los globales.
    if (Object.hasOwn(props, "page") && props.page.type !== "integer")
        props.page = { type: "integer", minimum: 1, maximum: MAX_PAGE, default: DEFAULT_PAGE };
    if (Object.hasOwn(props, "limit") && props.limit.type !== "integer")
        props.limit = { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT };
    return Object.entries(props).map(([name, schema]) => ({
        name,
        in: "query",
        required: required.includes(name),
        ...(QUERY_DESCRIPTIONS[name] && { description: QUERY_DESCRIPTIONS[name] }),
        schema,
    }));
}

const REF_BY_STATUS: Record<number, string> = {
    400: "BadRequest",
    401: "Unauthorized",
    403: "Forbidden",
    404: "NotFound",
    405: "MethodNotAllowed",
    409: "Conflict",
    413: "PayloadTooLarge",
    415: "UnsupportedMediaType",
    422: "UnprocessableEntity",
    426: "UpgradeRequired",
    429: "TooManyRequests",
    503: "ServiceUnavailable",
    504: "GatewayTimeout",
};

const X_CACHE_HEADERS: Json = {
    "X-Cache": {
        description:
            "Resultado de la caché de lectura (HIT, MISS o BYPASS). Solo se emite con CACHE_DEBUG_HEADER=true.",
        schema: { type: "string", enum: ["HIT", "MISS", "BYPASS"] },
    },
};

const jsonBody = (schema: Json): Json => ({ required: true, content: { "application/json": { schema } } });

function buildRegisterBodyWithRole(): Json {
    const schema = buildRegisterBody();
    delete properties(schema).refreshTransport;
    const props = properties(toOpenApiSchema(createUserSchema));
    properties(schema).role = props.role;
    return schema;
}

interface ResourceSpec {
    tag: OperationTag;
    path: string;
    singular: string;
    plural: string;
    label: string;
    listQuery: z.ZodType;
    listDescription?: string;
    cached?: boolean;
    createBody: z.ZodType;
    updateBody: z.ZodType;
    updateBodyDoc?: Json;
    updateSummary?: string;
    listErrors: readonly number[];
    createErrors: readonly number[];
    getErrors: readonly number[];
    updateErrors: readonly number[];
    deleteErrors: readonly number[];
}

function resourceOperations(spec: ResourceSpec): DocumentedOperation[] {
    const base = { tag: spec.tag, public: false } as const;
    const item = `${spec.path}/{id}`;
    return [
        {
            ...base,
            method: "get",
            path: spec.path,
            operationId: `list${spec.plural}`,
            summary: `Listar ${spec.label} con paginación`,
            ...(spec.listDescription !== undefined && { description: spec.listDescription }),
            success: {
                status: 200,
                schema: `${spec.singular}Page`,
                description: "Página de resultados",
                ...(spec.cached && { headers: X_CACHE_HEADERS }),
            },
            errors: spec.listErrors,
            query: toOpenApiSchema(spec.listQuery),
        },
        {
            ...base,
            method: "post",
            path: spec.path,
            operationId: `create${spec.singular}`,
            summary: `Crear ${spec.label}`,
            success: { status: 201, schema: spec.singular, description: "Recurso creado" },
            errors: spec.createErrors,
            body: toOpenApiSchema(spec.createBody),
        },
        {
            ...base,
            method: "get",
            path: item,
            operationId: `get${spec.singular}`,
            summary: `Obtener ${spec.label} por id`,
            success: { status: 200, schema: spec.singular, description: "Recurso" },
            errors: spec.getErrors,
            pathParams: ["id"],
        },
        {
            ...base,
            method: "patch",
            path: item,
            operationId: `update${spec.singular}`,
            summary: spec.updateSummary ?? `Editar ${spec.label}`,
            success: { status: 200, schema: spec.singular, description: "Recurso actualizado" },
            errors: spec.updateErrors,
            pathParams: ["id"],
            body: spec.updateBodyDoc ?? toOpenApiSchema(spec.updateBody),
        },
        {
            ...base,
            method: "delete",
            path: item,
            operationId: `delete${spec.singular}`,
            summary: `Eliminar ${spec.label}`,
            success: { status: 204, description: "Recurso eliminado" },
            errors: spec.deleteErrors,
            pathParams: ["id"],
        },
    ];
}

const SETTLEMENT_RESOURCE: ResourceSpec = {
    tag: "Liquidaciones",
    path: "/liquidaciones",
    singular: "Settlement",
    plural: "Settlements",
    label: "liquidación de pago",
    cached: true,
    listQuery: settlementListQuerySchema,
    createBody: createSettlementSchema,
    updateBody: updateSettlementSchema,
    // La edición y el cambio de estado comparten método y ruta: se distinguen por la clave `estado`, y como la edición
    // es estricta (additionalProperties: false) un cuerpo solo encaja en una de las dos ramas.
    updateBodyDoc: {
        oneOf: [
            { $ref: "#/components/schemas/SettlementUpdateRequest" },
            { $ref: "#/components/schemas/SettlementStatusChangeRequest" },
        ],
    },
    updateSummary: "Editar una liquidación de pago pendiente o cambiar su estado (cuerpo con `estado`)",
    listErrors: [400, 401, 403, 404, 405],
    createErrors: [400, 401, 403, 405, 409, 413, 415, 422],
    getErrors: [401, 403, 404, 405],
    updateErrors: [400, 401, 403, 404, 405, 409, 413, 415],
    deleteErrors: [401, 403, 404, 405, 409],
};

const EXPENSE_RESOURCE: ResourceSpec = {
    tag: "Gastos",
    path: "/gastos",
    singular: "Expense",
    plural: "Expenses",
    label: "gasto",
    cached: true,
    listQuery: expenseListQuerySchema,
    createBody: createExpenseSchema,
    updateBody: updateExpenseSchema,
    listErrors: [400, 401, 403, 404, 405],
    createErrors: [400, 401, 403, 405, 409, 413, 415, 422],
    getErrors: [401, 403, 404, 405],
    updateErrors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
    deleteErrors: [401, 403, 404, 405, 409],
};

const SPLIT_EXPENSE_OPERATION: DocumentedOperation = {
    method: "post",
    path: "/gastos/repartir",
    operationId: "splitExpense",
    tag: "Gastos",
    summary: "Registrar un gasto calculando el reparto exacto entre los participantes",
    description:
        "Reparte amountInCents con el método del mayor resto (equal, percentage en puntos base que suman 10000, shares o exact que suma el monto) y registra el gasto y sus participaciones de forma atómica, igual que POST /gastos. La suma de las partes es siempre el monto exacto.",
    public: false,
    success: { status: 201, schema: "Expense", description: "Gasto creado con las participaciones calculadas" },
    replay: {
        status: 200,
        description: "Repetición idempotente: el gasto ya creado, en su estado actual",
        headers: {
            "Idempotent-Replayed": {
                description: "Solo en la repetición de una petición con la misma Idempotency-Key (200): `true`.",
                schema: { type: "string", enum: ["true"] },
            },
        },
    },
    errors: [400, 401, 403, 405, 409, 413, 415, 422],
    headerParams: [
        {
            name: "Idempotency-Key",
            description:
                "Opcional, 8-64 caracteres [A-Za-z0-9_-]. Misma clave y mismo cuerpo repiten el resultado con 200 y `Idempotent-Replayed: true` sin nuevos efectos; la misma clave con otro cuerpo, o con el gasto ya eliminado, responde 409; una clave inválida, 400. La clave es por usuario.",
            schema: { type: "string", pattern: IDEMPOTENCY_KEY_PATTERN.source, example: "gasto-hogar-0001" },
        },
    ],
    body: { $ref: "#/components/schemas/SplitExpenseRequest" },
};

const CATEGORY_SEARCH_NOTE =
    "`q` es una subcadena del nombre que no distingue mayúsculas ni acentos (la ñ sí es distinta de la n).";

// La escritura se retiró: cada usuario y cada hogar edita su propia lista.
const CATEGORY_OPERATIONS: DocumentedOperation[] = [
    {
        method: "get",
        path: "/categoriagastos",
        operationId: "listCategories",
        tag: "Categorías",
        summary: "Listar las categorías predeterminadas con paginación",
        description: CATEGORY_SEARCH_NOTE,
        public: false,
        success: { status: 200, schema: "CategoryPage", description: "Página de resultados", headers: X_CACHE_HEADERS },
        errors: [400, 401, 405],
        query: toOpenApiSchema(categoryListQuerySchema),
    },
    {
        method: "get",
        path: "/categoriagastos/{id}",
        operationId: "getCategory",
        tag: "Categorías",
        summary: "Obtener una categoría predeterminada por id",
        public: false,
        success: { status: 200, schema: "Category", description: "Recurso" },
        errors: [401, 404, 405],
        pathParams: ["id"],
    },
];

function budgetOperations(path: string): DocumentedOperation[] {
    return [
        {
            method: "get",
            path,
            operationId: `listBudgets`,
            tag: "Presupuestos",
            summary: `Listar presupuestos de un hogar con filtros y paginación`,
            public: false,
            success: { status: 200, schema: "BudgetPage", description: "Página de presupuestos" },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(budgetListQuerySchema),
        },
        {
            method: "post",
            path,
            operationId: `createBudget`,
            tag: "Presupuestos",
            summary: `Crear un presupuesto de categoría para un hogar`,
            public: false,
            success: { status: 201, schema: "Budget", description: "Presupuesto creado" },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateBudgetRequest" },
        },
    ];
}

const TRANSITION_DOCS: Readonly<Record<SettlementStatus, { operationId: string; summary: string }>> = {
    [SettlementStatus.CALCULATED_PENDING]: {
        operationId: "markSettlementCalculatedPending",
        summary: "Rechazar el pago declarado y devolver la liquidación a CALCULATED_PENDING",
    },
    [SettlementStatus.NOTIFIED]: {
        operationId: "markSettlementNotified",
        summary: "Notificar la liquidación (CALCULATED_PENDING a NOTIFIED)",
    },
    [SettlementStatus.PAID_UNDER_REVIEW]: {
        operationId: "markSettlementPaidUnderReview",
        summary: "Declarar el pago (NOTIFIED a PAID_UNDER_REVIEW)",
    },
    [SettlementStatus.VERIFIED_SETTLED]: {
        operationId: "markSettlementVerifiedSettled",
        summary: "Verificar el pago y reducir el saldo cruzado (PAID_UNDER_REVIEW a VERIFIED_SETTLED)",
    },
    [SettlementStatus.CANCELLED]: {
        operationId: "markSettlementCancelled",
        summary: "Anular la liquidación (a CANCELLED desde cualquier estado no terminal)",
    },
};

function settlementStateOperations(path: string): DocumentedOperation[] {
    const transitions = SETTLEMENT_TRANSITION_ROUTES.map(([route, target]): DocumentedOperation => {
        const docs = TRANSITION_DOCS[target];
        return {
            method: "patch",
            path: `${path}/{id}/${route}`,
            operationId: docs.operationId,
            tag: "Liquidaciones",
            summary: docs.summary,
            public: false,
            success: { status: 200, schema: "Settlement", description: "Liquidación en el nuevo estado" },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SettlementTransitionRequest" },
        };
    });
    return [
        ...transitions,
        {
            method: "patch",
            path: `${path}/{id}/estado`,
            operationId: `changeSettlementStatus`,
            tag: "Liquidaciones",
            summary: `Cambiar el estado de una liquidación indicando el destino en el cuerpo`,
            public: false,
            success: { status: 200, schema: "Settlement", description: "Liquidación en el nuevo estado" },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SettlementStatusChangeRequest" },
        },
        {
            method: "get",
            path: `${path}/{id}/historial`,
            operationId: `getSettlementHistory`,
            tag: "Liquidaciones",
            summary: `Consultar el historial de cambios de estado de una liquidación`,
            public: false,
            success: { status: 200, schema: "SettlementHistoryPage", description: "Historial en orden cronológico" },
            errors: [401, 403, 404, 405],
            pathParams: ["id"],
        },
    ];
}

// Fuera de OPENAPI_OPERATIONS: solo existe con WS_ENABLED y no es una operación REST que las pruebas de rutas puedan ejercitar.
export const REALTIME_OPERATION: DocumentedOperation = {
    method: "get",
    path: "/ws",
    operationId: "connectRealtime",
    tag: "Tiempo real",
    summary: "Abrir el canal WebSocket de eventos en tiempo real",
    description:
        'Canal WebSocket de solo servidor a cliente (OpenAPI 3 no modela WebSockets: esta operacion documenta el handshake y el catalogo de mensajes). Solo existe con WS_ENABLED distinto de false; sin el, un Upgrade recibe 404. Conexion: new WebSocket("wss://host/api/v1/ws", ["bearer", "<jwt>"]) en el navegador, o la cabecera Authorization: Bearer <jwt> desde Node, k6 o curl. El token nunca se acepta en la query string. El servidor negocia solo el subprotocolo bearer (nunca devuelve el token). Una peticion HTTP normal sin Upgrade responde 426; sin credencial valida, 401 sin motivo; con WS_ALLOWED_ORIGINS configurada y un Origin ausente o no listado, 403; al superar WS_MAX_CONNECTIONS_PER_USER (defecto 5), 429. Al abrir, el servidor envia {"type":"connection.ready","data":{"userId","heartbeatIntervalMs"}}. Cada evento llega como un mensaje de texto JSON {"id","type","occurredAt","groupId","data"}: expense.created {expenseId, categoryId, amountInCents, paidBy, participantCount} y balance.changed {cause} a los miembros actuales del hogar (la pertenencia se consulta al emitir; el administrador del sistema recibe solo lo de sus hogares); budget.exceeded {budgetId, categoryId, categoryName, limitAmountInCents, spentAmountInCents} a los miembros cuando el gasto acumulado de una categoria pasa de no superar a superar el limite de un presupuesto del periodo; installment.created|paid|advanced|cancelled|charged|rescheduled|updated {purchaseId, accountId, paidInstallments, totalInstallments} solo al dueno de la cuenta. Los mensajes no se persisten ni se reenvian: tras una desconexion el cliente se pone al dia con GET /eventos. Latidos: ping del servidor cada WS_HEARTBEAT_INTERVAL_MS (defecto 30000); la conexion que no responde pong se termina en el ciclo siguiente. Codigos de cierre: 1001 apagado del servidor, 1003 mensaje binario, 1009 mensaje del cliente mayor de 1 KiB, 1013 cliente lento, 4401 token expirado o revocado con POST /auth/logout. Los mensajes del cliente se ignoran. Con varias replicas o con npm run cluster solo recibe el cliente conectado al proceso que atendio la escritura.',
    public: false,
    success: {
        status: 101,
        description: "Switching Protocols: canal abierto con el subprotocolo bearer",
    },
    errors: [401, 403, 404, 405, 426, 429],
};

const SET_COOKIE_HEADER: Json = {
    "Set-Cookie": {
        description:
            "Solo con refreshTransport=cookie: zx_refresh=<token>; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=<segundos> (más Secure con REFRESH_COOKIE_SECURE). El token no viaja entonces en el cuerpo.",
        schema: { type: "string" },
    },
};

const CLEAR_COOKIE_HEADER: Json = {
    "Set-Cookie": {
        description: "Solo si la petición traía un refresh token o la cookie zx_refresh: la expira con Max-Age=0.",
        schema: { type: "string" },
    },
};

const NO_STORE_HEADER: Json = {
    "Cache-Control": { description: "Siempre no-store.", schema: { type: "string", enum: ["no-store"] } },
};

function redirectHeaders(description: string): Json {
    return { Location: { description, schema: { type: "string", format: "uri" } } };
}

const GOOGLE_CALLBACK_QUERY: Json = {
    type: "object",
    properties: { code: { type: "string" }, state: { type: "string" }, error: { type: "string" } },
};

const DECLARED_OPERATIONS: readonly DocumentedOperation[] = [
    {
        method: "get",
        path: "/health",
        operationId: "getHealth",
        tag: "Salud",
        summary: "Estado del servicio y de sus dependencias",
        public: true,
        success: { status: 200, schema: "Health", description: "Servicio operativo" },
        errors: [405],
    },
    {
        method: "get",
        path: "/metricas/rendimiento",
        operationId: "getPerformanceMetrics",
        tag: "Salud",
        summary: "Contadores de cache (Cache Hit Ratio por origen) y estado del pool de PostgreSQL del proceso",
        description:
            "Solo existe si la API arranco con METRICS_TOKEN (minimo 16 caracteres); sin esa variable responde 404 igual que una ruta inexistente. Exige Authorization: Bearer <METRICS_TOKEN>; un JWT de usuario no sirve. Los contadores son por proceso y acumulados desde el arranque; hitRatio es hits/(hits+misses) a 4 decimales, null sin lecturas, y excluye bypass y errors. pool es null con PERSISTENCE_DRIVER=memory. La lectura no consulta PostgreSQL ni Redis.",
        public: true,
        metricsToken: true,
        success: {
            status: 200,
            schema: "PerformanceMetrics",
            description: "Estadisticas del proceso",
            headers: {
                "Cache-Control": {
                    description: "Siempre no-store: los contadores cambian con cada lectura.",
                    schema: { type: "string", enum: ["no-store"] },
                },
            },
        },
        errors: [401, 404, 405],
    },
    {
        method: "get",
        path: "/items",
        operationId: "listPublicCatalog",
        tag: "Categorías",
        summary: "Catálogo público de solo lectura (categorías de gasto) con paginación",
        description: CATEGORY_SEARCH_NOTE,
        public: true,
        success: { status: 200, schema: "CategoryPage", description: "Página del catálogo" },
        errors: [400, 405],
        query: toOpenApiSchema(categoryListQuerySchema),
    },
    {
        method: "post",
        path: "/auth/register",
        operationId: "registerUser",
        tag: "Autenticación",
        summary: "Registrar un usuario y emitir un token",
        public: true,
        success: {
            status: 201,
            schema: "AuthSession",
            description: "Usuario creado",
            headers: { ...SET_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 405, 409, 413, 415],
        body: buildRegisterBody(),
    },
    {
        method: "post",
        path: "/auth/login",
        operationId: "loginUser",
        tag: "Autenticación",
        summary: "Iniciar sesión y emitir un token",
        public: true,
        success: {
            status: 200,
            schema: "AuthSession",
            description: "Sesión iniciada",
            headers: { ...SET_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 401, 405, 413, 415, 429],
        body: buildLoginBody(),
    },
    {
        method: "get",
        path: "/auth/me",
        operationId: "getCurrentUser",
        tag: "Autenticación",
        summary: "Obtener el usuario autenticado",
        public: false,
        success: { status: 200, schema: "User", description: "Usuario autenticado" },
        errors: [401, 403, 405],
    },
    {
        method: "post",
        path: "/auth/logout",
        operationId: "logoutUser",
        tag: "Autenticación",
        summary: "Cerrar la sesión: revoca el token presentado (idempotente)",
        description:
            "Revoca el access token con el que se llama y, si se presenta el refresh token (cuerpo o cookie zx_refresh), toda su familia de renovaciones; nunca otras sesiones del usuario. Repetir la llamada con un token ya revocado también responde 204. Un refresh token de otro usuario se ignora. El cuerpo es opcional: {} o { refreshToken }; con la cookie zx_refresh el Content-Type debe ser application/json (415 si no) y si llegan cookie y cuerpo con token a la vez responde 400.",
        public: false,
        success: {
            status: 204,
            description: "Sesión cerrada; el token deja de valer en toda ruta protegida",
            headers: { ...CLEAR_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 401, 405, 413, 415],
        body: buildRefreshBody(logoutSchema),
    },
    {
        method: "post",
        path: "/auth/refresh-token",
        operationId: "refreshSession",
        tag: "Autenticación",
        summary: "Renovar la sesión: canjea el refresh token por un access token y un refresh token nuevos",
        description:
            "Cada refresh token sirve una sola vez: se rota en cada uso y el anterior queda consumido. Presentar uno ya consumido tras la ventana de gracia (REFRESH_REUSE_GRACE_SECONDS, 10 s) se trata como robo: se revoca toda la familia y su último access token y responde 401. Dentro de la ventana responde 409 (carrera legítima, sin revocar; el cliente debe usar el token que ganó). La inactividad máxima es de 7 días (deslizante) y la vida absoluta de 30 días desde el inicio de la familia. El token viaja en el cuerpo o en la cookie zx_refresh (si llegan ambos responde 400). Con la cookie el Content-Type debe ser application/json (aunque el cuerpo sea {}): un tipo distinto, o la cookie sin Content-Type, responde 415 sin rotar nada (defensa CSRF junto con SameSite=Strict). Orden de respuestas: 415 por tipo de contenido, 400 por forma, 429 por límite por IP (REFRESH_RATE_LIMIT_MAX en REFRESH_RATE_LIMIT_WINDOW_SECONDS, solo cuentan los 401), luego 401 o 409. El 401 no distingue desconocido, vencido, revocado ni reutilizado.",
        public: true,
        success: {
            status: 200,
            schema: "AuthSession",
            description: "Sesión renovada con un refresh token nuevo",
            headers: { ...SET_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 401, 405, 409, 413, 415, 429],
        body: buildRefreshBody(refreshSchema),
    },
    {
        method: "post",
        path: "/auth/refresh-token/revoke",
        operationId: "revokeRefreshSession",
        tag: "Autenticación",
        summary: "Revocar la familia de un refresh token sin presentar access token (idempotente)",
        description:
            "Responde siempre 204 si el token tiene forma válida, exista o no, para no revelar su estado; sin token (ni cuerpo ni cookie) también 204. Un 400 solo indica forma inválida; con la cookie o con un Content-Type que no sea application/json responde 415 sin revocar nada.",
        public: true,
        success: {
            status: 204,
            description: "Familia revocada (o token desconocido: indistinguible)",
            headers: { ...CLEAR_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 405, 413, 415],
        body: buildRefreshBody(revokeSchema),
    },
    {
        method: "get",
        path: "/auth/providers",
        operationId: "getAuthProviders",
        tag: "Autenticación",
        summary: "Saber qué proveedores de acceso están configurados",
        public: true,
        success: { status: 200, schema: "AuthProviders", description: "Proveedores", headers: NO_STORE_HEADER },
        errors: [400, 405],
    },
    {
        method: "get",
        path: "/auth/google/start",
        operationId: "startGoogleSignIn",
        tag: "Autenticación",
        summary: "Empezar a entrar o registrarse con Google (navegación, no XHR)",
        description:
            "Redirige a Google con código de autorización, scope openid email profile, prompt=select_account, state, nonce y PKCE S256, y fija la cookie firmada zx_google (HttpOnly, SameSite=Lax, Path=/api/v1/auth/google, 10 minutos). 404 si Google no está configurado.",
        public: true,
        success: {
            status: 303,
            description: "Redirección a Google",
            headers: { ...redirectHeaders("Página de autorización de Google."), ...NO_STORE_HEADER },
        },
        errors: [400, 404, 405],
    },
    {
        method: "get",
        path: "/auth/google/callback",
        operationId: "completeGoogleSignIn",
        tag: "Autenticación",
        summary: "Retorno de Google: abre la sesión o vincula la cuenta y vuelve a la aplicación",
        description:
            "Siempre redirige a la aplicación. Al entrar va a APP_PUBLIC_URL/acceso/google: con resultado=ok (y nuevo=1 si creó la cuenta) fija zx_refresh; si no, error=cancelado, sesion_expirada, google_fallo, correo_no_verificado, cuenta_existente, cuenta_ya_vinculada o demasiados_intentos. Si el flujo lo inició POST /auth/google/link va a APP_PUBLIC_URL/perfil?google= con los valores de esa ruta. Límite: GOOGLE_AUTH_RATE_LIMIT_IP_MAX retornos (30) por IP cada 15 minutos. 404 si Google no está configurado. Borra zx_google.",
        public: true,
        success: {
            status: 303,
            description: "Redirección a la aplicación",
            headers: { ...redirectHeaders("Ruta fija de la aplicación."), ...NO_STORE_HEADER },
        },
        errors: [404, 405],
        query: GOOGLE_CALLBACK_QUERY,
    },
    {
        method: "get",
        path: "/auth/methods",
        operationId: "getAuthMethods",
        tag: "Autenticación",
        summary: "Saber cómo entra la cuenta propia y qué se le pide para las acciones delicadas",
        public: false,
        success: { status: 200, schema: "AuthMethods", description: "Métodos de acceso", headers: NO_STORE_HEADER },
        errors: [400, 401, 405],
    },
    {
        method: "post",
        path: "/auth/google/link",
        operationId: "startGoogleLink",
        tag: "Autenticación",
        summary: "Empezar a vincular Google a la cuenta propia",
        description:
            "Exige el correo confirmado (422 email_not_verified) y la contraseña actual (422 current_password_incorrect, con el mismo freno que el inicio de sesión). 409 si la cuenta ya tiene Google, 404 si Google no está configurado. Responde la URL a la que la aplicación debe navegar y fija la cookie zx_google ligada a esta sesión. El retorno vuelve a APP_PUBLIC_URL/perfil?google=vinculada, google_en_uso, sesion_no_valida, cuenta_ya_vinculada, cancelado, google_fallo, correo_no_verificado o demasiados_intentos; no abre ni cambia sesiones.",
        public: false,
        success: {
            status: 200,
            schema: "GoogleAuthorization",
            description: "Navegar a Google",
            headers: NO_STORE_HEADER,
        },
        errors: [400, 401, 404, 405, 409, 413, 415, 422, 429],
        body: toOpenApiSchema(googleLinkSchema),
    },
    {
        method: "post",
        path: "/auth/google/unlink",
        operationId: "unlinkGoogle",
        tag: "Autenticación",
        summary: "Desvincular Google de la cuenta propia",
        description:
            "Exige la contraseña actual (422 current_password_required o current_password_incorrect). Una cuenta sin contraseña responde 422 password_required_to_unlink: primero tiene que crear una. Sin Google vinculado responde 204 sin efectos. No cierra sesiones.",
        public: false,
        success: { status: 204, description: "Google desvinculado", headers: NO_STORE_HEADER },
        errors: [400, 401, 405, 413, 415, 422, 429],
        body: toOpenApiSchema(googleUnlinkSchema),
    },
    {
        method: "post",
        path: "/auth/email-verification",
        operationId: "requestEmailVerification",
        tag: "Autenticación",
        summary: "Reenviar el correo de verificación (no envía nada si ya está verificado)",
        public: false,
        success: { status: 202, description: "Solicitud aceptada", headers: NO_STORE_HEADER },
        errors: [400, 401, 405, 413, 415, 429],
        body: toOpenApiSchema(emailVerificationRequestSchema),
    },
    {
        method: "post",
        path: "/auth/email-verification/confirm",
        operationId: "confirmEmail",
        tag: "Autenticación",
        summary: "Confirmar el correo con el token del enlace",
        public: true,
        success: { status: 204, description: "Correo verificado", headers: NO_STORE_HEADER },
        errors: [400, 405, 413, 415, 422, 429],
        body: toOpenApiSchema(emailConfirmationSchema),
    },
    {
        method: "post",
        path: "/auth/password-recovery",
        operationId: "requestPasswordRecovery",
        tag: "Autenticación",
        summary: "Pedir el enlace para restablecer la contraseña; responde igual exista o no la cuenta",
        public: true,
        success: { status: 202, description: "Solicitud aceptada", headers: NO_STORE_HEADER },
        errors: [400, 405, 413, 415, 429],
        body: toOpenApiSchema(passwordRecoverySchema),
    },
    {
        method: "post",
        path: "/auth/password-recovery/confirm",
        operationId: "resetPassword",
        tag: "Autenticación",
        summary: "Restablecer la contraseña con el token del enlace; cierra todas las sesiones y no abre una nueva",
        public: true,
        success: { status: 204, description: "Contraseña cambiada", headers: NO_STORE_HEADER },
        errors: [400, 405, 413, 415, 422, 429],
        body: toOpenApiSchema(passwordResetSchema),
    },
    {
        method: "post",
        path: "/auth/change-code",
        operationId: "requestChangeCode",
        tag: "Autenticación",
        summary: "Pedir el código por correo para cambiar la contraseña, el correo o eliminar la cuenta",
        description:
            "Exige la contraseña actual (422 current_password_required si falta; las cuentas sin contraseña no la envían) y un correo confirmado. El código (6 dígitos, 10 minutos, 5 intentos, un solo uso) va al correo actual de la cuenta; solo vale el último pedido por propósito. Límite: 1 cada 60 s, 3 por hora y 10 al día por cuenta y propósito.",
        public: false,
        success: { status: 202, description: "Código en camino", headers: NO_STORE_HEADER },
        replay: { status: 204, description: "No hace falta código: el envío de correo está apagado" },
        errors: [400, 401, 405, 413, 415, 422, 429],
        body: toOpenApiSchema(changeCodeSchema),
    },
    {
        method: "post",
        path: "/auth/password",
        operationId: "changePassword",
        tag: "Autenticación",
        summary: "Cambiar la contraseña con la actual; revoca las sesiones previas y devuelve una nueva",
        description:
            "Exige currentPassword (422 current_password_required si falta). Con envío de correo activo exige además code (de POST /auth/change-code con purpose password) y el correo confirmado; 422 code_required, code_invalid_or_expired o email_not_verified. Una cuenta sin contraseña crea la primera sin currentPassword, solo con el código; sin envío de correo responde 422 email_code_unavailable.",
        public: false,
        success: {
            status: 200,
            schema: "AuthSession",
            description: "Contraseña cambiada y sesión nueva",
            headers: { ...SET_COOKIE_HEADER, ...NO_STORE_HEADER },
        },
        errors: [400, 401, 405, 413, 415, 422, 429],
        body: toOpenApiSchema(changePasswordSchema),
    },
    {
        method: "get",
        path: "/auth/account-deletion",
        operationId: "previewAccountDeletion",
        tag: "Autenticación",
        summary: "Ver qué impide eliminar la cuenta propia y qué queda abierto en cada hogar; no cambia nada",
        public: false,
        success: {
            status: 200,
            schema: "AccountDeletionPreview",
            description: "Estado previo al borrado",
            headers: NO_STORE_HEADER,
        },
        errors: [400, 401, 405],
    },
    {
        method: "post",
        path: "/auth/account-deletion",
        operationId: "deleteOwnAccount",
        tag: "Autenticación",
        summary: "Eliminar la cuenta propia; es irreversible",
        description:
            "Borra los datos privados, anonimiza el historial compartido, cierra todas las sesiones y libera el correo. Exige currentPassword, salvo en cuentas sin contraseña (que sin envío de correo responden 422 email_code_unavailable). Con envío de correo activo exige además code (de POST /auth/change-code con purpose delete_account) y el correo confirmado. 409 con reason last_system_admin o last_group_admin (con groupId) sin consumir el código.",
        public: false,
        success: { status: 204, description: "Cuenta eliminada", headers: NO_STORE_HEADER },
        errors: [400, 401, 405, 409, 413, 415, 422, 429],
        body: toOpenApiSchema(accountDeletionSchema),
    },
    {
        method: "get",
        path: "/usuarios",
        operationId: "listUsers",
        tag: "Usuarios",
        summary: "Listar usuarios con paginación",
        public: false,
        success: { status: 200, schema: "UserPage", description: "Página de usuarios" },
        errors: [400, 401, 403, 405],
        query: toOpenApiSchema(userListQuerySchema),
    },
    {
        method: "get",
        path: "/usuarios/{id}",
        operationId: "getUser",
        tag: "Usuarios",
        summary: "Obtener un usuario por id",
        public: false,
        success: { status: 200, schema: "User", description: "Usuario" },
        errors: [401, 403, 404, 405],
        pathParams: ["id"],
    },
    {
        method: "patch",
        path: "/usuarios/{id}/rol",
        operationId: "changeUserRole",
        tag: "Usuarios",
        summary: "Cambiar el rol global de un usuario",
        description:
            "Responde 409 sin cambiar nada si es el propio rol, si degrada al último administrador del sistema o si pasa a READER a quien es el único administrador efectivo de algún hogar.",
        public: false,
        success: { status: 200, schema: "User", description: "Usuario con el rol actualizado" },
        errors: [400, 401, 403, 404, 405, 409, 413, 415],
        pathParams: ["id"],
        body: toOpenApiSchema(changeUserRoleSchema),
    },
    {
        method: "post",
        path: "/usuarios",
        operationId: "createUser",
        tag: "Usuarios",
        summary: "Crear un usuario con rol (administrador del sistema)",
        public: false,
        success: { status: 201, schema: "User", description: "Usuario creado" },
        errors: [400, 401, 403, 405, 409, 413, 415],
        body: buildRegisterBodyWithRole(),
    },
    {
        method: "patch",
        path: "/usuarios/{id}",
        operationId: "updateUser",
        tag: "Usuarios",
        summary: "Editar nombre o correo de un usuario (él mismo o un administrador del sistema)",
        description:
            "Con envío de correo activo, cambiar el correo propio exige currentPassword, code (de POST /auth/change-code con purpose email) y el correo actual confirmado. Cambiar el nombre no los pide. Un administrador del sistema puede cambiar el nombre de otra cuenta, no su correo: un correo distinto responde 403 sin cambiar nada. Una cuenta sin contraseña no envía currentPassword; sin envío de correo responde 422 email_code_unavailable.",
        public: false,
        success: { status: 200, schema: "User", description: "Usuario actualizado" },
        errors: [400, 401, 403, 404, 405, 409, 413, 415, 422, 429],
        pathParams: ["id"],
        body: toOpenApiSchema(updateUserSchema),
    },
    {
        method: "delete",
        path: "/usuarios/{id}",
        operationId: "deleteUser",
        tag: "Usuarios",
        summary: "Eliminar la cuenta de otro usuario (administrador del sistema); es irreversible",
        description:
            "Aplica el mismo borrado que POST /auth/account-deletion, sin contraseña ni código. 409 si es la propia cuenta, si es el único administrador del sistema (reason last_system_admin) o si deja un hogar compartido sin administrador efectivo (reason last_group_admin con groupId).",
        public: false,
        success: { status: 204, description: "Usuario eliminado" },
        errors: [401, 403, 404, 405, 409],
        pathParams: ["id"],
    },
    ...resourceOperations({
        tag: "Hogares",
        path: "/grupohogares",
        singular: "Group",
        plural: "Groups",
        label: "hogar",
        listQuery: groupListQuerySchema,
        createBody: createGroupSchema,
        updateBody: updateGroupSchema,
        listErrors: [400, 401, 405],
        createErrors: [400, 401, 403, 405, 409, 413, 415],
        getErrors: [401, 403, 404, 405],
        updateErrors: [400, 401, 403, 404, 405, 409, 413, 415],
        deleteErrors: [401, 403, 404, 405, 409],
    }),
    {
        method: "get",
        path: "/grupohogares/{id}/miembros",
        operationId: "listMembers",
        tag: "Miembros",
        summary: "Listar los miembros de un hogar",
        public: false,
        success: { status: 200, schema: "MemberList", description: "Miembros del hogar" },
        errors: [401, 403, 404, 405],
        pathParams: ["id"],
    },
    ...invitationOperations(),
    {
        method: "patch",
        path: "/grupohogares/{id}/miembros/{usuarioId}",
        operationId: "updateMember",
        tag: "Miembros",
        summary: "Cambiar el rol de un miembro en el hogar",
        description:
            "Responde 409 sin cambiar nada si degrada al único `GROUP_ADMIN` o al único administrador efectivo del hogar. Un administrador del hogar es efectivo si es `GROUP_ADMIN`, su cuenta no está eliminada y su rol global no es `READER`.",
        public: false,
        success: { status: 200, schema: "Member", description: "Miembro actualizado" },
        errors: [400, 401, 403, 404, 405, 409, 413, 415],
        pathParams: ["id", "usuarioId"],
        body: toOpenApiSchema(updateMemberSchema),
    },
    {
        method: "delete",
        path: "/grupohogares/{id}/miembros/{usuarioId}",
        operationId: "removeMember",
        tag: "Miembros",
        summary: "Quitar a un miembro del hogar o abandonarlo",
        description:
            "Cualquier miembro, también la cuenta Lectora, puede salir de un hogar; quitar a otro exige administrarlo (403). Salir no borra nada de lo registrado y volver requiere otra invitación. Responde 409 sin cambiar nada si retira al único `GROUP_ADMIN` o al único administrador efectivo del hogar, o si el miembro tiene dependencias en él. Un administrador del hogar es efectivo si es `GROUP_ADMIN`, su cuenta no está eliminada y su rol global no es `READER`.",
        public: false,
        success: { status: 204, description: "Miembro eliminado" },
        errors: [401, 403, 404, 405, 409],
        pathParams: ["id", "usuarioId"],
    },
    {
        method: "get",
        path: "/grupos/{id}/balance",
        operationId: "getGroupBalance",
        tag: "Hogares",
        summary: "Consultar los saldos cruzados netos por par de usuarios del hogar",
        public: false,
        description:
            "Se almacena en caché con TTL y se invalida con cualquier escritura del hogar (gastos, participaciones, liquidaciones, préstamos, abonos y membresías); la autorización se comprueba antes de la caché.",
        success: {
            status: 200,
            schema: "GroupBalance",
            description: "Deudas netas distintas de cero",
            headers: X_CACHE_HEADERS,
        },
        errors: [401, 403, 404, 405],
        pathParams: ["id"],
    },
    {
        method: "get",
        path: "/grupos/{id}/balances",
        operationId: "getGroupNetBalances",
        tag: "Hogares",
        summary: "Consultar el neto de cada persona del hogar",
        description:
            "Neto en centavos por persona calculado desde los saldos cruzados: positivo si le deben, negativo si debe. Incluye a todos los miembros (con 0 si no tienen saldo) y a quien tenga saldos aunque ya no sea miembro; la suma es siempre 0. Orden: neto descendente y userId ascendente. Se almacena en caché con TTL y se invalida con cualquier escritura del hogar.",
        public: false,
        success: {
            status: 200,
            schema: "GroupNetBalances",
            description: "Neto por persona",
            headers: X_CACHE_HEADERS,
        },
        errors: [401, 403, 404, 405],
        pathParams: ["id"],
    },
    {
        method: "get",
        path: "/grupos/{id}/deudas",
        operationId: "getGroupDebts",
        tag: "Hogares",
        summary: "Consultar el plan mínimo de pagos que salda los netos del hogar",
        description:
            "Plan informativo: reduce los netos a a lo sumo n - 1 pagos entre personas. Es una consulta, no crea liquidaciones. Un pago del plan puede unir a dos personas que no tienen una deuda directa en los saldos cruzados; POST /liquidaciones/saldar solo acepta pagos entre un deudor y un acreedor con saldo directo y responde 409 en otro caso. Se almacena en caché con TTL y se invalida con cualquier escritura del hogar.",
        public: false,
        success: {
            status: 200,
            schema: "GroupDebts",
            description: "Pagos simplificados, de mayor a menor monto",
            headers: X_CACHE_HEADERS,
        },
        errors: [401, 403, 404, 405],
        pathParams: ["id"],
    },
    {
        method: "get",
        path: "/grupos/{id}/libreta",
        operationId: "getGroupLedger",
        tag: "Hogares",
        summary: "Consultar la libreta del hogar: gastos vigentes y préstamos, del más nuevo al más viejo",
        description:
            "Lista unificada y paginada de los gastos vigentes (sin borrados) y los préstamos del hogar, por fecha descendente y id ascendente al empatar. Nunca incluye cuentas, saldos, movimientos ni compras a plazos de los miembros. Se almacena en caché con TTL y se invalida con cualquier escritura del hogar; la autorización se comprueba antes de la caché y la paginación se aplica después. Solo acepta page y limit.",
        public: false,
        success: {
            status: 200,
            schema: "GroupLedgerPage",
            description: "Página de la libreta",
            headers: X_CACHE_HEADERS,
        },
        errors: [400, 401, 403, 404, 405],
        pathParams: ["id"],
        query: toOpenApiSchema(ledgerQuerySchema),
    },
    SPLIT_EXPENSE_OPERATION,
    {
        method: "post",
        path: "/liquidaciones/saldar",
        operationId: "settleDebt",
        tag: "Liquidaciones",
        summary: "Saldar total o parcialmente una deuda cruzada y registrar el pago",
        public: false,
        success: {
            status: 201,
            schema: "SettleDebtResult",
            description: "Pago registrado como verificado y deuda restante",
        },
        errors: [400, 401, 403, 405, 409, 413, 415, 422],
        body: { $ref: "#/components/schemas/SettleDebtRequest" },
    },
    ...CATEGORY_OPERATIONS,
    ...categoryOperations(),
    ...resourceOperations(EXPENSE_RESOURCE),
    ...resourceOperations({
        tag: "Participaciones",
        path: "/participaciongastos",
        singular: "Participation",
        plural: "Participations",
        label: "participación en un gasto",
        listQuery: participationListQuerySchema,
        createBody: createParticipationSchema,
        updateBody: updateParticipationSchema,
        listErrors: [400, 401, 403, 404, 405],
        createErrors: [400, 401, 403, 405, 409, 413, 415, 422],
        getErrors: [401, 403, 404, 405],
        updateErrors: [400, 401, 403, 404, 405, 409, 413, 415],
        deleteErrors: [401, 403, 404, 405, 409],
    }),
    ...resourceOperations(SETTLEMENT_RESOURCE),
    ...settlementStateOperations("/liquidaciones"),
    ...budgetOperations("/presupuestos"),
    ...loanOperations(),
    ...investmentOperations(),
    ...shoppingListOperations(),
    ...contactOperations(),
    ...feedbackOperations(),
    ...releaseNoteOperations(),
    ...limitsOperations(),
    ...supportOperations(),
    ...recurringPaymentOperations(),
    ...userPreferencesOperations(),
    ...personalDebtOperations(),
    ...householdDebtOperations(),
    ...myShareOperations(),
    ...personalFinanceOperations(),
    ...allMovementsOperations(),
    ...dashboardOperations(),
    ...installmentPurchaseOperations(),
    ...notificationOperations(),
    ...eventOperations(),
    ...auditOperations(),
    ...projectionOperations(),
    ...reportOperations(),
];

// Toda operación salvo la sonda de salud y el retorno de Google (que añade parámetros propios) valida su entrada de forma
// estricta, así que declara 400 aunque su literal no lo liste.
export const OPENAPI_OPERATIONS: readonly DocumentedOperation[] = DECLARED_OPERATIONS.map((operation) =>
    operation.operationId === "getHealth" ||
    operation.operationId === "getPerformanceMetrics" ||
    operation.operationId === "completeGoogleSignIn" ||
    operation.errors.includes(400)
        ? operation
        : { ...operation, errors: [400, ...operation.errors] },
);

function buildOperation(op: DocumentedOperation): Json {
    const responses: Record<string, Json> = {};
    responses[String(op.success.status)] = {
        description: op.success.description,
        ...(op.success.schema && {
            content: { "application/json": { schema: { $ref: `#/components/schemas/${op.success.schema}` } } },
        }),
        ...(op.success.binary && {
            content: { [op.success.binary.contentType]: { schema: { type: "string", format: "binary" } } },
        }),
        ...(op.success.text && {
            content: { [op.success.text.contentType]: { schema: { type: "string" } } },
        }),
        headers: { ...op.success.headers, ...REQUEST_ID_HEADER_REF },
    };
    if (op.replay) {
        responses[String(op.replay.status)] = {
            description: op.replay.description,
            ...(op.success.schema && {
                content: { "application/json": { schema: { $ref: `#/components/schemas/${op.success.schema}` } } },
            }),
            headers: { ...op.replay.headers, ...REQUEST_ID_HEADER_REF },
        };
    }
    for (const status of op.errors) {
        responses[String(status)] = { $ref: `#/components/responses/${REF_BY_STATUS[status] ?? "Error"}` };
    }
    responses.default = { $ref: "#/components/responses/UnexpectedError" };

    const parameters: Json[] = [];
    for (const name of op.pathParams ?? []) {
        parameters.push({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } });
    }
    if (op.query) parameters.push(...buildListParameters(op.query));
    for (const header of op.headerParams ?? []) parameters.push({ ...header, in: "header", required: false });

    return {
        operationId: op.operationId,
        tags: [op.tag],
        summary: op.summary,
        ...(op.description && { description: op.description }),
        security: op.metricsToken ? [{ metricsToken: [] }] : op.public ? [] : [{ bearerAuth: [] }],
        ...(parameters.length > 0 && { parameters }),
        ...(op.body && { requestBody: jsonBody(op.body) }),
        responses,
    };
}

const REQUEST_ID_HEADER_REF: Json = { "X-Request-Id": { $ref: "#/components/headers/RequestId" } };

function errorResponse(description: string, extra: Json = {}): Json {
    return {
        description,
        ...extra,
        headers: { ...(extra.headers as Json | undefined), ...REQUEST_ID_HEADER_REF },
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    };
}

const UUID_SCHEMA = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const NULLABLE_TEXT = { type: "string", nullable: true };
const CENTS = { type: "integer", minimum: 1, description: "Monto en centavos." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

export function pageOf(item: string): Json {
    return object({
        data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
        totalPages: { type: "integer" },
    });
}

function buildEntitySchemas(): Record<string, Json> {
    const participation = object({
        id: UUID_SCHEMA,
        expenseId: UUID_SCHEMA,
        userId: UUID_SCHEMA,
        amountInCents: { type: "integer", minimum: 0 },
        createdAt: DATE_TIME,
    });
    const member = object({
        userId: UUID_SCHEMA,
        name: { type: "string" },
        email: { type: "string", format: "email", nullable: true, description: "null si la cuenta se eliminó." },
        deleted: { type: "boolean" },
        role: { type: "string", enum: Object.values(GroupRole) },
        joinedAt: DATE_TIME,
    });
    return {
        Group: object({
            id: UUID_SCHEMA,
            name: { type: "string" },
            description: NULLABLE_TEXT,
            createdBy: UUID_SCHEMA,
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
            myRole: {
                type: "string",
                nullable: true,
                enum: [...Object.values(GroupRole), null],
                description: "Rol de quien consulta dentro del hogar.",
            },
            memberCount: { type: "integer", minimum: 0 },
        }),
        GroupPage: pageOf("Group"),
        Member: member,
        AccountDeletionPreview: object({
            codeRequired: { type: "boolean" },
            blockers: {
                type: "array",
                items: object({
                    reason: { type: "string", enum: [...ACCOUNT_DELETION_BLOCK_REASONS] },
                    groups: { type: "array", items: object({ id: UUID_SCHEMA, name: { type: "string" } }) },
                }),
            },
            pending: {
                type: "array",
                items: object({
                    groupId: UUID_SCHEMA,
                    name: { type: "string" },
                    netInCents: { type: "integer", description: "Positivo: le deben; negativo: debe." },
                    openSettlements: { type: "integer", minimum: 0 },
                    openLoans: { type: "integer", minimum: 0 },
                    openDebts: { type: "integer", minimum: 0 },
                }),
            },
        }),
        GroupBalance: object({
            data: {
                type: "array",
                items: object({
                    debtorId: UUID_SCHEMA,
                    creditorId: UUID_SCHEMA,
                    amountInCents: { type: "integer", minimum: 1 },
                }),
            },
        }),
        GroupNetBalances: object({
            data: {
                type: "array",
                items: object({
                    userId: UUID_SCHEMA,
                    netInCents: {
                        type: "integer",
                        description: "Positivo: le deben. Negativo: debe. La suma de la lista es 0.",
                    },
                }),
            },
        }),
        GroupLedgerEntry: object({
            type: { type: "string", enum: ["expense", "loan"] },
            id: UUID_SCHEMA,
            description: { type: "string" },
            amountInCents: { type: "integer", minimum: 0 },
            date: { type: "string", format: "date-time" },
            involvedUserIds: { type: "array", items: UUID_SCHEMA },
            implicitPayerShareInCents: { type: "integer", minimum: 0 },
        }),
        GroupLedgerPage: pageOf("GroupLedgerEntry"),
        GroupDebts: object({
            data: {
                type: "array",
                items: object({
                    debtorId: UUID_SCHEMA,
                    creditorId: UUID_SCHEMA,
                    amountInCents: { type: "integer", minimum: 1 },
                }),
            },
        }),
        SplitExpenseRequest: { ...toOpenApiSchema(splitExpenseSchema), discriminator: { propertyName: "splitType" } },
        MemberList: object({ data: { type: "array", items: { $ref: "#/components/schemas/Member" } } }),
        Category: object({ id: UUID_SCHEMA, name: { type: "string" }, createdAt: DATE_TIME, updatedAt: DATE_TIME }),
        CategoryPage: pageOf("Category"),
        Participation: participation,
        ParticipationPage: pageOf("Participation"),
        Expense: object({
            id: UUID_SCHEMA,
            folio: { type: "string", pattern: "^GAS-\\d{6,}$", example: "GAS-000001" },
            groupId: UUID_SCHEMA,
            paidBy: UUID_SCHEMA,
            categoryId: UUID_SCHEMA,
            categoryName: {
                type: "string",
                description: "Nombre vigente de la categoría; `Unknown` si no se puede resolver.",
            },
            shoppingListId: {
                ...UUID_SCHEMA,
                nullable: true,
                description:
                    "Lista de compras de la que viene el gasto (origen SHOPPING_LIST en mi parte); null si no está vinculado.",
            },
            description: { type: "string" },
            notes: NULLABLE_TEXT,
            amountInCents: CENTS,
            date: DATE_TIME,
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
            participations: { type: "array", items: { $ref: "#/components/schemas/Participation" } },
            debts: {
                type: "array",
                description:
                    "Deudas del hogar ligadas al gasto, solo para su acreedor, su deudor y los gestores; vacío para el resto. Sin concepto ni notas.",
                items: object({
                    id: UUID_SCHEMA,
                    debtorUserId: UUID_SCHEMA,
                    amountInCents: CENTS,
                    status: { type: "string", enum: ["ACTIVE", "DISPUTED", "SETTLED", "CANCELLED"] },
                }),
            },
        }),
        ExpensePage: object({
            ...properties(pageOf("Expense")),
            totalInCents: {
                type: "integer",
                minimum: 0,
                description: "Suma en centavos de todos los gastos que cumplen los filtros, sin importar la página.",
            },
        }),
        Settlement: object({
            id: UUID_SCHEMA,
            groupId: UUID_SCHEMA,
            fromUserId: UUID_SCHEMA,
            toUserId: UUID_SCHEMA,
            amountInCents: CENTS,
            status: { type: "string", enum: Object.values(SettlementStatus) },
            notes: NULLABLE_TEXT,
            paidAt: { ...DATE_TIME, nullable: true },
            verifiedAt: { ...DATE_TIME, nullable: true },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        SettlementPage: pageOf("Settlement"),
        SettlementUpdateRequest: toOpenApiSchema(updateSettlementSchema),
        SettlementTransitionRequest: toOpenApiSchema(settlementTransitionSchema),
        SettlementStatusChangeRequest: toOpenApiSchema(settlementStatusChangeSchema),
        SettlementHistoryEntry: object({
            id: UUID_SCHEMA,
            settlementId: UUID_SCHEMA,
            fromStatus: {
                type: "string",
                enum: [...Object.values(SettlementStatus), null],
                nullable: true,
                description: "null solo en la entrada de creación.",
            },
            toStatus: { type: "string", enum: Object.values(SettlementStatus) },
            actorUserId: UUID_SCHEMA,
            notes: NULLABLE_TEXT,
            createdAt: DATE_TIME,
        }),
        SettlementHistoryPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/SettlementHistoryEntry" } },
        }),
        SettleDebtRequest: toOpenApiSchema(settleDebtSchema),
        SettleDebtResult: {
            allOf: [
                { $ref: "#/components/schemas/Settlement" },
                object({
                    remainingInCents: {
                        type: "integer",
                        minimum: 0,
                        description: "Deuda que queda del pagador hacia el acreedor, 0 si quedó saldada.",
                    },
                }),
            ],
        },
        Budget: object({
            id: UUID_SCHEMA,
            groupId: UUID_SCHEMA,
            categoryId: UUID_SCHEMA,
            limitAmountInCents: CENTS,
            periodStart: DATE_TIME,
            periodEnd: DATE_TIME,
            createdBy: UUID_SCHEMA,
            createdAt: DATE_TIME,
        }),
        BudgetPage: pageOf("Budget"),
        CreateBudgetRequest: toOpenApiSchema(createBudgetSchema),
        ...loanSchemas(),
        ...investmentSchemas(),
        ...shoppingListSchemas(),
        ...contactSchemas(),
        ...feedbackSchemas(),
        ...releaseNoteSchemas(),
        ...limitsSchemas(),
        ...scopedCategorySchemas(),
        ...invitationSchemas(),
        ...supportSchemas(),
        ...recurringPaymentSchemas(),
        ...userPreferencesSchemas(),
        ...personalDebtSchemas(),
        ...householdDebtSchemas(),
        ...myShareSchemas(),
        ...notificationSchemas(),
        ...personalFinanceSchemas(),
        ...allMovementsSchemas(),
        ...dashboardSchemas(),
        ...installmentPurchaseSchemas(),
        ...eventSchemas(),
        ...auditSchemas(),
        ...projectionSchemas(),
        ...reportSchemas(),
    };
}

function buildComponents(): OpenApiDocument["components"] {
    const userProperties = {
        id: { type: "string", format: "uuid" },
        email: { type: "string", format: "email" },
        name: { type: "string" },
        role: { type: "string", enum: Object.values(UserRole) },
        createdAt: { type: "string", format: "date-time" },
        emailVerified: { type: "boolean" },
    };
    const serviceState = { type: "string", enum: ["up", "down", "disabled"] };
    return {
        securitySchemes: {
            bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
            cookieAuth: {
                type: "apiKey",
                in: "cookie",
                name: "zx_refresh",
                description:
                    "Solo informativo (las rutas de renovación y revocación son públicas): refresh token en cookie HttpOnly con Path=/api/v1/auth y SameSite=Strict, aceptada también por logout.",
            },
            metricsToken: {
                type: "http",
                scheme: "bearer",
                description: "Valor de la variable METRICS_TOKEN de la API; no es un JWT de usuario.",
            },
        },
        schemas: {
            ...buildEntitySchemas(),
            User: {
                type: "object",
                required: Object.keys(userProperties),
                properties: userProperties,
            },
            UserPage: {
                type: "object",
                required: ["data", "page", "limit", "total", "totalPages"],
                properties: {
                    data: { type: "array", items: { $ref: "#/components/schemas/User" } },
                    page: { type: "integer" },
                    limit: { type: "integer" },
                    total: { type: "integer" },
                    totalPages: { type: "integer" },
                },
            },
            AuthProviders: {
                type: "object",
                required: ["google"],
                properties: { google: { type: "boolean" } },
            },
            GoogleAuthorization: {
                type: "object",
                required: ["authorizationUrl"],
                properties: { authorizationUrl: { type: "string", format: "uri" } },
            },
            AuthMethods: {
                type: "object",
                required: ["hasPassword", "codeRequired", "google"],
                properties: {
                    hasPassword: { type: "boolean" },
                    codeRequired: { type: "boolean", description: "true si las acciones delicadas piden código." },
                    google: {
                        type: "object",
                        nullable: true,
                        required: ["email", "linkedAt"],
                        properties: {
                            email: { type: "string", format: "email" },
                            linkedAt: { type: "string", format: "date-time" },
                        },
                    },
                },
            },
            AuthSession: {
                type: "object",
                required: ["user", "accessToken", "tokenType", "expiresIn"],
                properties: {
                    user: { $ref: "#/components/schemas/User" },
                    accessToken: { type: "string", description: "JWT para la cabecera Authorization: Bearer." },
                    tokenType: { type: "string", enum: ["Bearer"] },
                    expiresIn: { type: "integer", description: "Vigencia del token en segundos." },
                    refreshToken: {
                        type: "string",
                        pattern: "^[A-Za-z0-9_-]{43}$",
                        description:
                            "Refresh token opaco de un solo uso; ausente con refreshTransport=cookie (viaja en Set-Cookie).",
                    },
                    refreshExpiresIn: {
                        type: "integer",
                        description:
                            "Segundos hasta que el refresh token vence (mínimo entre inactividad y vida absoluta).",
                    },
                },
            },
            CacheOriginStats: {
                type: "object",
                required: ["hits", "misses", "hitRatio"],
                properties: {
                    hits: { type: "integer", minimum: 0 },
                    misses: { type: "integer", minimum: 0 },
                    hitRatio: {
                        type: "number",
                        nullable: true,
                        minimum: 0,
                        maximum: 1,
                        description: "hits/(hits+misses) a 4 decimales; null si no hubo lecturas.",
                    },
                },
            },
            PerformanceMetrics: {
                type: "object",
                required: ["timestamp", "cache", "pool"],
                properties: {
                    timestamp: { type: "string", format: "date-time" },
                    cache: {
                        type: "object",
                        required: [
                            "enabled",
                            "mode",
                            "health",
                            "hits",
                            "misses",
                            "bypass",
                            "errors",
                            "evictions",
                            "hitRatio",
                            "redis",
                            "memory",
                        ],
                        properties: {
                            enabled: { type: "boolean" },
                            mode: { type: "string", enum: ["redis", "memory"] },
                            health: { type: "string", enum: ["up", "degraded", "disabled"] },
                            hits: { type: "integer", minimum: 0 },
                            misses: { type: "integer", minimum: 0 },
                            bypass: { type: "integer", minimum: 0 },
                            errors: { type: "integer", minimum: 0 },
                            evictions: { type: "integer", minimum: 0 },
                            hitRatio: { type: "number", nullable: true, minimum: 0, maximum: 1 },
                            redis: { $ref: "#/components/schemas/CacheOriginStats" },
                            memory: { $ref: "#/components/schemas/CacheOriginStats" },
                        },
                    },
                    pool: {
                        type: "object",
                        nullable: true,
                        required: ["driver", "max", "total", "idle", "waiting", "errors"],
                        properties: {
                            driver: { type: "string", enum: ["postgres"] },
                            max: { type: "integer", minimum: 1 },
                            total: { type: "integer", minimum: 0 },
                            idle: { type: "integer", minimum: 0 },
                            waiting: { type: "integer", minimum: 0 },
                            errors: { type: "integer", minimum: 0 },
                        },
                    },
                },
            },
            Health: {
                type: "object",
                required: ["status", "timestamp", "services", "queue", "compute"],
                properties: {
                    status: {
                        type: "string",
                        enum: ["ok", "degraded"],
                        description:
                            "ok: el proceso atiende y la base responde o no hay base configurada; degraded: el proceso atiende y la base no responde (services.database = down). Redis, caché, cola y cómputo caídos no cambian status. El código HTTP es 200 en ambos casos.",
                    },
                    timestamp: { type: "string", format: "date-time" },
                    services: {
                        type: "object",
                        required: ["database", "redis", "cache", "queue", "compute"],
                        properties: {
                            database: serviceState,
                            redis: serviceState,
                            cache: {
                                type: "string",
                                enum: ["up", "degraded", "disabled"],
                                description:
                                    "up: caché respaldada por Redis; degraded: solo LRU en memoria; disabled: CACHE_ENABLED=false.",
                            },
                            queue: {
                                type: "string",
                                enum: ["up", "degraded", "down", "disabled"],
                                description:
                                    "up: cola BullMQ sobre Redis que responde; degraded: doble en memoria (no persistente ni compartido); down: Redis sin respuesta a tiempo; disabled: sin cola configurada.",
                            },
                            compute: {
                                type: "string",
                                enum: ["up", "degraded", "disabled"],
                                description:
                                    "up: pool de hilos (workerpool); degraded: COMPUTE_DRIVER=inline (hilo principal, sin aislamiento) o sondeo fallido; disabled: sin pool configurado. No altera status.",
                            },
                        },
                    },
                    queue: {
                        type: "object",
                        nullable: true,
                        description:
                            "Contadores de la cola; null cuando services.queue es down o disabled. Nunca incluye URL, nombres de trabajo ni datos.",
                        required: ["driver", "waiting", "active", "delayed", "failed", "deadLettered", "workers"],
                        properties: {
                            driver: { type: "string", enum: ["redis", "memory"] },
                            waiting: { type: "integer", minimum: 0 },
                            active: { type: "integer", minimum: 0 },
                            delayed: { type: "integer", minimum: 0 },
                            failed: { type: "integer", minimum: 0 },
                            deadLettered: { type: "integer", minimum: 0 },
                            workers: { type: "integer", minimum: 0 },
                        },
                    },
                    compute: {
                        type: "object",
                        nullable: true,
                        description:
                            "Contadores del pool de cómputo; null cuando services.compute es disabled o el sondeo falló. Nunca incluye nombres de tarea, payloads ni errores.",
                        required: [
                            "driver",
                            "totalWorkers",
                            "busyWorkers",
                            "idleWorkers",
                            "pendingTasks",
                            "activeTasks",
                        ],
                        properties: {
                            driver: { type: "string", enum: ["workerpool", "inline"] },
                            totalWorkers: { type: "integer", minimum: 0 },
                            busyWorkers: { type: "integer", minimum: 0 },
                            idleWorkers: { type: "integer", minimum: 0 },
                            pendingTasks: { type: "integer", minimum: 0 },
                            activeTasks: { type: "integer", minimum: 0 },
                        },
                    },
                },
            },
            Error: {
                type: "object",
                required: ["error"],
                properties: {
                    error: {
                        type: "object",
                        required: ["code", "message"],
                        properties: {
                            code: { type: "string", enum: Object.keys(ERROR_MESSAGES) },
                            message: { type: "string" },
                            details: {
                                type: "array",
                                items: {
                                    type: "object",
                                    required: ["field", "message"],
                                    properties: {
                                        field: { type: "string" },
                                        message: { type: "string" },
                                        availableInCents: { type: "integer", minimum: 0 },
                                        groupId: { type: "string", format: "uuid" },
                                        categoryId: {
                                            type: "string",
                                            description: "Categoría que provoca el 409 de categorías.",
                                        },
                                        count: {
                                            type: "integer",
                                            minimum: 0,
                                            description: "Registros que impiden quitar la categoría.",
                                        },
                                        resource: {
                                            type: "string",
                                            enum: [...LIMITED_RESOURCES],
                                            description: "Recurso cuyo tope se rebasó (409 limit_reached).",
                                        },
                                        limit: {
                                            type: "integer",
                                            minimum: 0,
                                            description: "Tope del 409 limit_reached o del 429 write_quota_exceeded.",
                                        },
                                        minimumTotalInCents: {
                                            type: "integer",
                                            minimum: 1,
                                            description:
                                                "Total mínimo que admite la compra (409 advances_exceed_total).",
                                        },
                                        debtId: { type: "string", format: "uuid" },
                                        reason: {
                                            type: "string",
                                            enum: [
                                                ...EXPENSE_REJECTION_REASONS,
                                                ...ACCOUNT_REJECTION_REASONS,
                                                ...ACCOUNT_DELETION_BLOCK_REASONS,
                                                ...CATEGORY_CONFLICT_REASONS,
                                                ...INSTALLMENT_EDIT_CONFLICT_REASONS,
                                                ...RELEASE_NOTE_CONFLICT_REASONS,
                                                ...BULK_COLLECTION_CONFLICT_REASONS,
                                                "limit_reached",
                                                "write_quota_exceeded",
                                            ],
                                            description:
                                                "Causa del 422 en las escrituras de gastos, en la asignación de categoría y en los flujos de la cuenta; en el 409 del borrado de cuenta y en los de categorías, qué lo impide.",
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
        responses: {
            BadRequest: errorResponse(
                "Petición inválida: campo desconocido, tipo incompatible, campo omitido o parámetro de consulta desconocido",
            ),
            Unauthorized: errorResponse(
                "Falta el token, es inválido, está expirado o fue revocado con POST /auth/logout",
                {
                    headers: { "WWW-Authenticate": { schema: { type: "string" } } },
                },
            ),
            Forbidden: errorResponse(
                "El rol no permite la operación o no se pertenece al hogar; la respuesta es idéntica exista o no el recurso",
            ),
            NotFound: errorResponse(
                "Recurso no encontrado; en las notificaciones también es la respuesta para las de otro usuario",
            ),
            MethodNotAllowed: errorResponse("Método no permitido", {
                headers: { Allow: { schema: { type: "string" } } },
            }),
            Conflict: errorResponse(
                "Conflicto con el estado actual: estado ya cambiado, duplicado o petición concurrente que perdió; vuelve a leer el recurso y reintenta si procede. El saldo insuficiente y el límite de crédito excedido tienen códigos propios (insufficient_funds, credit_limit_exceeded)",
            ),
            PayloadTooLarge: errorResponse("Cuerpo demasiado grande"),
            UnsupportedMediaType: errorResponse("Tipo de contenido no soportado"),
            UpgradeRequired: errorResponse(
                "La ruta solo atiende conexiones WebSocket: la petición HTTP no trae Upgrade",
                {
                    headers: {
                        Upgrade: { schema: { type: "string", enum: ["websocket"] } },
                    },
                },
            ),
            TooManyRequests: errorResponse(
                "Demasiados intentos fallidos de inicio de sesión o de renovación, demasiadas solicitudes de correo, demasiados intentos con invitaciones, demasiados comentarios enviados o el cupo diario de escrituras agotado",
                {
                    headers: {
                        "Retry-After": {
                            schema: { type: "integer", minimum: 1 },
                            description: "Segundos hasta poder reintentar",
                        },
                    },
                },
            ),
            UnprocessableEntity: errorResponse("Parámetros de consulta inválidos o regla semántica incumplida"),
            ServiceUnavailable: errorResponse(
                "Servicio no disponible temporalmente (por ejemplo, pool de cómputo saturado)",
                {
                    headers: {
                        "Retry-After": {
                            schema: { type: "integer", minimum: 1 },
                            description: "Segundos hasta poder reintentar; solo con el pool saturado.",
                        },
                    },
                },
            ),
            GatewayTimeout: errorResponse("La operación excedió su tiempo límite"),
            UnexpectedError: errorResponse("Error inesperado"),
        },
        headers: {
            RequestId: {
                description:
                    "Identificador de correlación de la petición: el X-Request-Id entrante si cumple el patrón, o un UUID v4 nuevo. Aparece en todas las líneas de log de la petición.",
                schema: { type: "string", pattern: REQUEST_ID_PATTERN.source },
            },
        },
    };
}

export function buildOpenApiDocument(): OpenApiDocument {
    const { version } = require("../../../package.json") as { version: string };
    const paths: Record<string, Json> = {};
    for (const op of [...OPENAPI_OPERATIONS, REALTIME_OPERATION]) {
        paths[op.path] = { ...paths[op.path], [op.method]: buildOperation(op) };
    }
    return {
        openapi: "3.0.3",
        info: {
            title: "Zaldeo API",
            version,
            description:
                "Documentación de la API v1. Validación estricta: toda operación (salvo GET /health) responde 400 ante propiedades de cuerpo o parámetros de consulta no declarados, tipos incompatibles y campos obligatorios omitidos. Sesión renovable: POST /auth/refresh-token canjea el refresh token (opaco, un solo uso, rotado en cada renovación) por un access token nuevo; la reutilización de uno consumido revoca toda la familia. Para el frontend: guarda el accessToken en memoria y el refresh token en la cookie zx_refresh (refreshTransport=cookie en register/login) o, sin cookie, en el almacenamiento propio del cliente; ante un 401 renueva una vez y reintenta; ante un 409 espera brevemente y usa el token que ganó. Control de acceso a objetos: un recurso de otro hogar o de otro usuario responde igual que uno inexistente (403 en hogares y usuarios, 404 en notificaciones). Roles: el rol global (SYSTEM_ADMIN, MEMBER, READER) es independiente del rol dentro de cada hogar (GROUP_ADMIN, MEMBER, READER). El administrador del sistema gestiona cuentas y bitácora, y accede a un hogar solo si es miembro, con el rol que tenga en él. Concurrencia: las escrituras que modifican saldos o estados se serializan por recurso; si dos peticiones simultáneas compiten, una se aplica y la otra recibe 409 (saldo insuficiente, estado ya cambiado o duplicado) o 404 (recurso ya eliminado), nunca un resultado intermedio. Sesiones: POST /auth/logout revoca el token presentado (lista negra en Redis con TTL igual a su vida restante, con respaldo en memoria); un token revocado responde 401 como cualquier token inválido, y si Redis no está disponible la comprobación degrada a no revocado (fail-open) con un aviso en el log. Endurecimiento HTTP: el cuerpo JSON no puede superar 100 KiB (102 400 bytes, configurable con HTTP_BODY_LIMIT_BYTES) y, si lo supera por cualquier vía (Content-Length, chunked o gzip inflado), responde 413 payload_too_large antes de autenticar; todas las respuestas, también las de error, llevan X-Content-Type-Options: nosniff y X-Frame-Options: DENY (CSP con frame-ancestors 'none') y ninguna X-Powered-By. Freno de login: tras 5 intentos fallidos desde el mismo correo e IP, POST /auth/login responde 429 con Retry-After (segundos restantes de una ventana fija de 900 s) incluso con la contraseña correcta; un login correcto reinicia el contador y el bloqueo se levanta solo al expirar la ventana. Gastos: cada gasto lleva un folio legible GAS-NNNNNN, consecutivo por hogar, sin huecos y sin reutilización (un alta fallida no lo consume ni borrar un gasto devuelve su número); es inmutable y 409 indica una colisión de folio o un estado incompatible, no un contenido repetido (dos gastos iguales son dos gastos). Cuentas, movimientos y compras a meses (/cuentas, /cuentas/cortes, /cuentas/{id}/resumen, /cuentas/{accountId}/movimientos, /compras-plazos) son personales: pertenecen al usuario del token (no al hogar), el rol READER no puede escribir (403) y un recurso de otro usuario, uno inexistente o un id mal formado responden el mismo 404, también al administrador del sistema. Fuera de /api/v1 solo existe esta documentación (/api/docs y /api/docs-json). Registro y correlación: toda respuesta, también las de error, lleva la cabecera X-Request-Id (visible a navegadores con Access-Control-Expose-Headers). Si la petición trae un X-Request-Id que cumple ^[A-Za-z0-9._-]{8,64}$ se devuelve igual; si no, se descarta y se genera un UUID v4. Cada línea de log JSON de esa petición (petición, errores 5xx, seguridad y revocación de tokens) lleva el mismo requestId, y los logs nunca contienen contraseñas, tokens, cabeceras, cuerpos ni consultas. El nivel mínimo se fija con LOG_LEVEL (debug, info, warn, error o silent; defecto info). Límites: cada recurso tiene un tope (GET /limites y GET /grupos/{id}/limites) y rebasarlo responde 409 limit_reached; cada usuario admite 500 escrituras (POST, PUT, PATCH, DELETE fuera de /auth) cada 24 horas y después responde 429 write_quota_exceeded con Retry-After; POST /auth/register admite 10 altas por IP y hora y 30 cada 24 horas (429 too_many_requests). Para probar rutas protegidas, llama a POST /auth/login, copia el accessToken y pégalo en Authorize (esquema bearerAuth).",
        },
        servers: [{ url: "/api/v1" }],
        tags: [
            { name: "Salud", description: "Estado del servicio" },
            { name: "Autenticación", description: "Registro, inicio de sesión y perfil" },
            { name: "Usuarios", description: "Consulta y gestión de usuarios" },
            { name: "Hogares", description: "Hogares compartidos (GrupoHogar)" },
            { name: "Miembros", description: "Membresía y rol de cada usuario en un hogar" },
            { name: "Invitaciones", description: "Entrar a un hogar con un código de un solo uso" },
            { name: "Categorías", description: "Categorías predeterminadas y las de cada hogar" },
            { name: "Cuentas", description: "Cuentas personales del usuario autenticado" },
            { name: "Movimientos", description: "Ingresos, gastos y transferencias de una cuenta propia" },
            {
                name: "Tablero",
                description:
                    "Resumen de solo lectura del usuario: cuentas, lo que debe y le deben, movimientos recientes y próximos pagos",
            },
            { name: "Compras a meses", description: "Compras a meses sin intereses de una cuenta propia" },
            { name: "Gastos", description: "Gastos del hogar y su reparto" },
            { name: "Participaciones", description: "Parte de cada usuario en un gasto" },
            { name: "Liquidaciones", description: "Pagos entre miembros para saldar deudas" },
            { name: "Prestamos", description: "Préstamos entre miembros de un hogar y sus abonos" },
            {
                name: "Inversiones",
                description: "Inversiones del hogar, aportes de cada miembro y rendimiento registrado",
            },
            { name: "Listas de compras", description: "Listas de compras del hogar, sus ítems y el precio de compra" },
            { name: "Contactos", description: "Agenda privada de contactos del usuario autenticado" },
            { name: "Límites", description: "Uso y topes por usuario y por hogar" },
            {
                name: "Comentarios",
                description: "Comentarios y reportes de los usuarios, que lee y marca el administrador del sistema",
            },
            {
                name: "Novedades",
                description:
                    "Notas de lo nuevo, una por fecha, que el administrador del sistema publica y cada usuario marca como vistas",
            },
            {
                name: "Soporte",
                description:
                    "Ayuda del administrador del sistema para recuperar una cuenta sin ver ni poner contraseñas, con aviso y plazo para cancelar",
            },
            {
                name: "DeudasPersonales",
                description: "Deudas de contactos hacia el usuario autenticado (acreedor), conectadas a sus cuentas",
            },
            {
                name: "DeudasHogar",
                description:
                    "Deudas de un miembro con quien pagó un gasto del hogar: cobros, disputa y anulación, reflejadas en el saldo cruzado",
            },
            {
                name: "PagosRecurrentes",
                description:
                    "Recordatorios de pagos periódicos con calendario derivado; la confirmación crea el egreso, sin cargo automático",
            },
            { name: "Presupuestos", description: "Límites de gasto por categoría y periodo de un hogar" },
            { name: "Notificaciones", description: "Bandeja personal de avisos sobre liquidaciones" },
            { name: "Eventos", description: "Registro de eventos de dominio de las operaciones críticas" },
            { name: "Auditoría", description: "Bitácora de auditoría inmutable de las operaciones críticas" },
            {
                name: "Tiempo real",
                description:
                    "Canal WebSocket de solo servidor a cliente con gastos nuevos, cambios de balance, parcialidades y presupuestos superados",
            },
            {
                name: "Reportes",
                description: "Reportes de solo lectura: balance, distribución de gastos y gasto contra presupuesto",
            },
        ],
        paths,
        components: buildComponents(),
    };
}
