import { z } from "zod";
import { DomainAggregate, DomainEventType } from "../../domain/domain-event-types.js";
import { AuditOutcome, SecurityAuditAction, SecurityAuditEntity } from "../../domain/security-audit-types.js";
import { dateField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const AUDIT_SORTABLE = ["sequence", "occurredAt"] as const;

export const auditListQuerySchema = z
    .strictObject({
        ...pageShape,
        actor: uuidField.optional(),
        entidad: z.enum([...Object.values(DomainAggregate), ...Object.values(SecurityAuditEntity)]).optional(),
        entidadId: uuidField.optional(),
        accion: z.enum([...Object.values(DomainEventType), ...Object.values(SecurityAuditAction)]).optional(),
        resultado: z.enum(AuditOutcome).optional(),
        from: dateField.optional(),
        to: dateField.optional(),
        ...sortFields(AUDIT_SORTABLE, { sortBy: "sequence", order: "desc" }),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });
