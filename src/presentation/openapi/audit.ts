import {
    AuditOutcome,
    AuditReason,
    SecurityAuditAction,
    SecurityAuditEntity,
} from "../../domain/security-audit-types.js";
import { auditListQuerySchema } from "../schemas/audit-schemas.js";
import type { DocumentedOperation } from "./openapi.js";
import { toOpenApiSchema } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

export function auditOperations(): DocumentedOperation[] {
    return [
        {
            method: "get",
            path: "/bitacora",
            operationId: "listAuditLogs",
            tag: "Auditoría",
            summary: "Listar la bitácora de auditoría inmutable, de la entrada más reciente a la más antigua",
            description:
                "Exclusivo del administrador del sistema (rol SYSTEM_ADMIN). Ve las entradas de seguridad, las compartidas sin hogar (como user.role_changed), las compartidas de los hogares de los que es miembro y las personales en las que él es el actor, con la IP y los estados previo y posterior. Las de hogares ajenos y las personales de otros usuarios (agregados como account, movement, installment_purchase, contact o household_debt) quedan fuera del listado y de `total`, con cualquier filtro. Las entradas anteriores al renombrado del rol conservan el valor HOUSEHOLD_ADMIN en sus estados. Cada operación crítica deja una entrada escrita en su misma transacción; los intentos de seguridad (login, registro y accesos denegados con 403) dejan una entrada propia, escrita fuera de esa transacción, con resultado, motivo y, en login y registro, la huella pseudónima del sujeto (nunca el correo). No hay endpoint de detalle ni de escritura.",
            public: false,
            success: {
                status: 200,
                schema: "AuditLogPage",
                description: "Página de entradas de auditoría",
                headers: {
                    "Cache-Control": {
                        description: "Siempre no-store: la bitácora crece con cada operación y contiene la IP.",
                        schema: { type: "string", enum: ["no-store"] },
                    },
                },
            },
            errors: [400, 401, 403, 405],
            query: toOpenApiSchema(auditListQuerySchema),
        },
    ];
}

export function auditSchemas(): Record<string, Json> {
    const state = {
        type: "object",
        nullable: true,
        additionalProperties: true,
    };
    return {
        SecurityAuditAction: { type: "string", enum: Object.values(SecurityAuditAction) },
        SecurityAuditEntity: { type: "string", enum: Object.values(SecurityAuditEntity) },
        AuditOutcome: { type: "string", enum: Object.values(AuditOutcome) },
        AuditLog: object({
            id: UUID,
            sequence: {
                type: "integer",
                minimum: 1,
                description: "Orden de inserción; estrictamente creciente aunque no contigua.",
            },
            eventId: {
                ...UUID,
                nullable: true,
                description: "Evento de dominio que originó la entrada (relación 1:1); null en las de seguridad.",
            },
            action: {
                oneOf: [
                    { $ref: "#/components/schemas/DomainEventType" },
                    { $ref: "#/components/schemas/SecurityAuditAction" },
                ],
            },
            entity: {
                oneOf: [
                    { $ref: "#/components/schemas/DomainAggregate" },
                    { $ref: "#/components/schemas/SecurityAuditEntity" },
                ],
            },
            entityId: { ...UUID, nullable: true },
            groupId: { ...UUID, nullable: true },
            actorId: { ...UUID, nullable: true },
            ipAddress: { type: "string", nullable: true, description: "IP del socket; null si no se conoce." },
            occurredAt: DATE_TIME,
            before: { ...state, description: "Estado previo (lista blanca, sin secretos); null si no aplica." },
            after: { ...state, description: "Estado posterior (lista blanca, sin secretos); null si no aplica." },
            outcome: { $ref: "#/components/schemas/AuditOutcome", description: "success en las de dominio." },
            reason: {
                type: "string",
                nullable: true,
                enum: [...Object.values(AuditReason), null],
                description: "Motivo cerrado de un intento de seguridad; null en las de dominio.",
            },
            resource: {
                type: "string",
                nullable: true,
                description:
                    "access.denied: método y plantilla de ruta; security.audit_suppressed: acción suprimida; null en las demás.",
            },
            subject: {
                type: "string",
                nullable: true,
                pattern: "^[0-9a-f]{16}$",
                description: "Huella pseudónima (HMAC) del correo en login y registro; nunca el correo.",
            },
        }),
        AuditLogPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
    };
}
