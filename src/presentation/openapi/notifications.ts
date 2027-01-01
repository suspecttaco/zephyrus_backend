import { NotificationType } from "../../domain/enums.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE_HEADERS: Json = {
    "Cache-Control": {
        description: "Siempre no-store: la bandeja es personal y cambia con cada evento.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const LIST_QUERY: Json = {
    type: "object",
    properties: {
        page: { type: "integer" },
        limit: { type: "integer" },
        leida: { type: "string", enum: ["true", "false"] },
        tipo: { type: "string", enum: Object.values(NotificationType) },
    },
};

const EMPTY_BODY: Json = { $ref: "#/components/schemas/EmptyObject" };

const BASE = "/notificaciones";

export function notificationOperations(): DocumentedOperation[] {
    const common = { tag: "Notificaciones", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listNotifications",
            summary: "Listar las notificaciones del usuario autenticado, de la más nueva a la más vieja",
            success: {
                status: 200,
                schema: "NotificationPage",
                description: "Página de notificaciones propias",
                headers: NO_STORE_HEADERS,
            },
            errors: [400, 401, 405],
            query: LIST_QUERY,
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/no-leidas`,
            operationId: "getUnreadNotificationCount",
            summary: "Contar las notificaciones no leídas del usuario autenticado",
            success: {
                status: 200,
                schema: "UnreadCount",
                description: "Cantidad de no leídas",
                headers: NO_STORE_HEADERS,
            },
            errors: [400, 401, 405],
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getNotification",
            summary: "Consultar una notificación propia (ajena, inexistente o mal formada dan el mismo 404)",
            success: {
                status: 200,
                schema: "Notification",
                description: "Notificación propia",
                headers: NO_STORE_HEADERS,
            },
            errors: [401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}/leida`,
            operationId: "markNotificationRead",
            summary: "Marcar una notificación propia como leída (idempotente: conserva el primer readAt)",
            success: {
                status: 200,
                schema: "Notification",
                description: "Notificación leída",
                headers: NO_STORE_HEADERS,
            },
            errors: [400, 401, 404, 405, 413, 415],
            pathParams: ["id"],
            body: EMPTY_BODY,
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/leidas`,
            operationId: "markAllNotificationsRead",
            summary: "Marcar como leídas todas las notificaciones no leídas del usuario autenticado",
            success: {
                status: 200,
                schema: "MarkAllReadResult",
                description: "Cantidad marcada",
                headers: NO_STORE_HEADERS,
            },
            errors: [400, 401, 405, 413, 415],
            body: EMPTY_BODY,
        },
    ];
}

export function notificationSchemas(): Record<string, Json> {
    return {
        NotificationType: { type: "string", enum: Object.values(NotificationType) },
        Notification: object({
            id: UUID,
            type: { $ref: "#/components/schemas/NotificationType" },
            message: {
                type: "string",
                minLength: 1,
                maxLength: 500,
                description:
                    "Texto en español; solo los avisos de deuda del hogar nombran a la contraparte, sin concepto ni notas.",
            },
            settlementId: {
                ...UUID,
                nullable: true,
                description: "null en los avisos de corte de tarjeta y en RELEASE_NOTE.",
            },
            groupId: {
                ...UUID,
                nullable: true,
                description: "null en los avisos de corte y en los recordatorios que no son de deudas del hogar.",
            },
            actorUserId: {
                ...UUID,
                nullable: true,
                description: "null en los avisos de corte y en los recordatorios.",
            },
            accountId: {
                ...UUID,
                nullable: true,
                description:
                    "Tarjeta de los avisos de corte, fecha límite y mensualidades, o cuenta del pago recurrente; null en los demás.",
            },
            cutOffDate: {
                type: "string",
                format: "date",
                nullable: true,
                description: "Fecha civil YYYY-MM-DD del corte avisado; null en liquidaciones.",
            },
            householdDebtId: {
                type: "string",
                format: "uuid",
                nullable: true,
                description:
                    "Deuda del hogar del aviso HOUSEHOLD_DEBT_* o del recordatorio de su vencimiento; null en los demás tipos.",
            },
            dueDate: {
                type: "string",
                format: "date",
                nullable: true,
                description: "Fecha civil YYYY-MM-DD que recuerda el aviso; null si no es un recordatorio de pago.",
            },
            recurringPaymentId: {
                ...UUID,
                nullable: true,
                description: "Pago recurrente del aviso RECURRING_PAYMENT_REMINDER; null en los demás tipos.",
            },
            personalDebtId: {
                ...UUID,
                nullable: true,
                description: "Deuda personal del aviso DEBT_COLLECTION_REMINDER; null en los demás tipos.",
            },
            amountInCents: {
                type: "integer",
                minimum: 1,
                nullable: true,
                description: "Monto en centavos; solo es null en RELEASE_NOTE.",
            },
            read: { type: "boolean" },
            readAt: { ...DATE_TIME, nullable: true },
            createdAt: { ...DATE_TIME, description: "Fecha del hecho que se notifica." },
        }),
        NotificationPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/Notification" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
        UnreadCount: object({ unreadCount: { type: "integer", minimum: 0 } }),
        MarkAllReadResult: object({ updated: { type: "integer", minimum: 0 } }),
        EmptyObject: {
            type: "object",
            additionalProperties: false,
            description: "Sin cuerpo o {}; cualquier clave da 400.",
        },
    };
}
