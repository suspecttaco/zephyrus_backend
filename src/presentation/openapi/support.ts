import {
    emailChangeTokenSchema,
    supportEmailChangeSchema,
    supportListQuerySchema,
    supportPasswordLinkSchema,
} from "../schemas/support-schemas.js";
import { SupportCanceller, SupportFailure, SupportKind, SupportStatus } from "../../domain/entities/support-request.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const TEXT = { type: "string" };
const DATE_TIME = { type: "string", format: "date-time" };
const NULLABLE_DATE_TIME = { ...DATE_TIME, nullable: true };
const oneOf = (values: Record<string, string>): Json => ({ type: "string", enum: Object.values(values) });
const nullableOneOf = (values: readonly string[]): Json => ({
    type: "string",
    enum: [...values, null],
    nullable: true,
});

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: datos de cuentas ajenas.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const ADMIN_BASE = "/soporte";
const OWN = "/auth/email-change";

const IDENTITY =
    "`reason` (10 a 500 caracteres) e `identityVerified: true` son obligatorios: la identidad se verifica fuera de la app. Sobre uno mismo u otro administrador responde 403 y una cuenta inexistente o eliminada, 404. Sin envío de correo responde 422 `mail_disabled`.";

export function supportOperations(): DocumentedOperation[] {
    const admin = { tag: "Soporte", public: false } as const;
    const anyone = { tag: "Soporte", public: true } as const;
    return [
        {
            ...admin,
            method: "get",
            path: `${ADMIN_BASE}/usuarios/{id}`,
            operationId: "getSupportAccount",
            summary: "Estado de una cuenta para decidir un soporte (administrador del sistema)",
            success: { status: 200, schema: "SupportAccount", description: "Estado de la cuenta", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...admin,
            method: "post",
            path: `${ADMIN_BASE}/usuarios/{id}/enlace-contrasena`,
            operationId: "sendSupportPasswordLink",
            summary: "Enviar a la persona un enlace para poner su contraseña (administrador del sistema)",
            description: `${IDENTITY} El enlace (30 minutos, un solo uso) solo viaja al correo actual de la cuenta. Máximo 1 cada 10 minutos y 3 cada 24 horas por cuenta: 429 con \`Retry-After\`.`,
            success: { status: 202, schema: "SupportRequest", description: "Solicitud registrada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 413, 415, 422, 429],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SupportPasswordLinkRequest" },
        },
        {
            ...admin,
            method: "post",
            path: `${ADMIN_BASE}/usuarios/{id}/cambio-correo`,
            operationId: "requestSupportEmailChange",
            summary: "Solicitar el cambio de correo de una cuenta (administrador del sistema)",
            description: `${IDENTITY} Si el administrador tiene contraseña debe enviar \`currentPassword\`. La cuenta no cambia: la persona confirma desde el correo nuevo (48 horas), el correo anterior recibe un aviso para cancelar y el cambio se aplica no antes de 24 horas después. 409 si el correo está en uso o ya hay una solicitud abierta, 422 \`email_unchanged\`. Máximo 3 por cuenta cada 30 días y 5 por administrador cada 24 horas.`,
            success: { status: 201, schema: "SupportRequest", description: "Solicitud creada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422, 429],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/SupportEmailChangeRequest" },
        },
        {
            ...admin,
            method: "get",
            path: `${ADMIN_BASE}/solicitudes`,
            operationId: "listSupportRequests",
            summary: "Listar las solicitudes de soporte (administrador del sistema)",
            description: "Las más recientes primero. `usuarioId` y `estado` filtran.",
            success: { status: 200, schema: "SupportRequestPage", description: "Página", headers: NO_STORE },
            errors: [400, 401, 403, 405],
            query: toOpenApiSchema(supportListQuerySchema),
        },
        {
            ...admin,
            method: "delete",
            path: `${ADMIN_BASE}/solicitudes/{id}`,
            operationId: "cancelSupportRequest",
            summary: "Cancelar un cambio de correo abierto (administrador del sistema)",
            description: "Repetir sobre una cancelada responde 204; cerrada de otro modo, 409.",
            success: { status: 204, description: "Cancelada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409],
            pathParams: ["id"],
        },
        {
            ...anyone,
            method: "post",
            path: `${OWN}/confirm`,
            operationId: "confirmEmailChange",
            summary: "Confirmar el correo nuevo con el token del enlace",
            description:
                "No cambia la cuenta todavía: programa el cambio y avisa al correo anterior. `appliesAt` es null hasta que ese aviso sale.",
            success: { status: 200, schema: "EmailChangeConfirmation", description: "Confirmado", headers: NO_STORE },
            errors: [400, 405, 409, 413, 415, 422, 429],
            body: { $ref: "#/components/schemas/EmailChangeTokenRequest" },
        },
        {
            ...anyone,
            method: "post",
            path: `${OWN}/cancel`,
            operationId: "cancelEmailChangeByToken",
            summary: "Cancelar el cambio con el enlace enviado al correo anterior",
            success: { status: 204, description: "Cancelado", headers: NO_STORE },
            errors: [400, 405, 413, 415, 422, 429],
            body: { $ref: "#/components/schemas/EmailChangeTokenRequest" },
        },
        {
            ...admin,
            method: "get",
            path: OWN,
            operationId: "getOwnEmailChange",
            summary: "Consultar mi cambio de correo pendiente",
            success: {
                status: 200,
                schema: "OwnEmailChange",
                description: "Solicitud abierta o null",
                headers: NO_STORE,
            },
            errors: [400, 401, 405],
        },
        {
            ...admin,
            method: "delete",
            path: OWN,
            operationId: "cancelOwnEmailChange",
            summary: "Cancelar mi cambio de correo pendiente",
            success: { status: 204, description: "Cancelado", headers: NO_STORE },
            errors: [400, 401, 404, 405],
        },
    ];
}

export function supportSchemas(): Record<string, Json> {
    const request = object({
        id: UUID,
        kind: oneOf(SupportKind),
        status: oneOf(SupportStatus),
        reason: TEXT,
        user: object({ id: UUID, name: TEXT, email: TEXT }),
        requestedBy: object({ id: UUID, name: TEXT }),
        newEmail: { type: "string", format: "email", nullable: true },
        createdAt: DATE_TIME,
        expiresAt: NULLABLE_DATE_TIME,
        confirmedAt: NULLABLE_DATE_TIME,
        appliesAt: NULLABLE_DATE_TIME,
        closedAt: NULLABLE_DATE_TIME,
        cancelledBy: nullableOneOf(Object.values(SupportCanceller)),
        failureReason: nullableOneOf(Object.values(SupportFailure)),
    });
    return {
        SupportRequest: request,
        SupportAccount: object({
            id: UUID,
            name: TEXT,
            email: TEXT,
            emailVerified: { type: "boolean" },
            hasPassword: { type: "boolean" },
            googleLinked: { type: "boolean" },
            mailEnabled: { type: "boolean" },
            blockedReason: nullableOneOf(["self", "system_admin"]),
            openRequest: { ...request, nullable: true },
        }),
        SupportRequestPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/SupportRequest" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
        EmailChangeConfirmation: object({ appliesAt: NULLABLE_DATE_TIME }),
        OwnEmailChange: object({
            pending: {
                ...object({
                    newEmailMasked: TEXT,
                    status: oneOf(SupportStatus),
                    appliesAt: NULLABLE_DATE_TIME,
                    createdAt: DATE_TIME,
                }),
                nullable: true,
            },
        }),
        SupportPasswordLinkRequest: toOpenApiSchema(supportPasswordLinkSchema),
        SupportEmailChangeRequest: toOpenApiSchema(supportEmailChangeSchema),
        EmailChangeTokenRequest: toOpenApiSchema(emailChangeTokenSchema),
    };
}
