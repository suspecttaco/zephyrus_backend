import { z } from "zod";
import { DomainAggregate, DomainEventType } from "../../domain/domain-event-types.js";
import { dateField, pageShape, uuidField } from "./entity-fields.js";
import { sortFields } from "./search-fields.js";

export const EVENT_SORTABLE = ["sequence", "occurredAt"] as const;

export const eventListQuerySchema = z
    .strictObject({
        ...pageShape,
        tipo: z.enum(DomainEventType).optional(),
        agregado: z.enum(DomainAggregate).optional(),
        agregadoId: uuidField.optional(),
        grupo: uuidField.optional(),
        from: dateField.optional(),
        to: dateField.optional(),
        ...sortFields(EVENT_SORTABLE, { sortBy: "sequence", order: "desc" }),
    })
    .refine((query) => query.from === undefined || query.to === undefined || query.from < query.to, {
        path: ["from"],
        params: { reason: "range_order" },
    });
