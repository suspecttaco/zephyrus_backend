import { DomainAggregate, DomainEventType } from "../../domain/domain-event-types.js";
import { eventListQuerySchema } from "../schemas/event-schemas.js";
import type { DocumentedOperation } from "./openapi.js";
import { toOpenApiSchema } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

export function eventOperations(): DocumentedOperation[] {
    return [
        {
            method: "get",
            path: "/eventos",
            operationId: "listDomainEvents",
            tag: "Eventos",
            summary: "Listar los eventos de dominio visibles para el usuario, del más reciente al más antiguo",
            description:
                "Un miembro o lector ve los eventos de sus hogares y los personales propios; el administrador global ve todos salvo los eventos personales de otros usuarios (cuentas, movimientos, compras a plazos y contactos: agregados account, movement, installment_purchase y contact), que nunca le llegan, con ningún filtro; sus propios eventos personales sí. No expone IP ni estados previo y posterior.",
            public: false,
            success: {
                status: 200,
                schema: "DomainEventPage",
                description: "Página de eventos",
                headers: {
                    "Cache-Control": {
                        description: "Siempre no-store: el registro crece con cada operación.",
                        schema: { type: "string", enum: ["no-store"] },
                    },
                },
            },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(eventListQuerySchema),
        },
    ];
}

export function eventSchemas(): Record<string, Json> {
    return {
        DomainEventType: { type: "string", enum: Object.values(DomainEventType) },
        DomainAggregate: { type: "string", enum: Object.values(DomainAggregate) },
        DomainEvent: object({
            id: UUID,
            sequence: {
                type: "integer",
                minimum: 1,
                description: "Orden de confirmación; estrictamente creciente aunque no contigua.",
            },
            type: { $ref: "#/components/schemas/DomainEventType" },
            aggregate: { $ref: "#/components/schemas/DomainAggregate" },
            aggregateId: UUID,
            groupId: { ...UUID, nullable: true, description: "Hogar que hace visible el evento; null si es personal." },
            actorId: UUID,
            occurredAt: DATE_TIME,
            payload: { type: "object", additionalProperties: true, description: "Resumen del hecho." },
        }),
        DomainEventPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/DomainEvent" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
    };
}
