import { SettlementStatus } from "../../domain/enums.js";
import { householdSummaryQuerySchema } from "../schemas/household-summary-schemas.js";
import type { DocumentedOperation } from "./openapi.js";
import { toOpenApiSchema } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const COUNT = { type: "integer", minimum: 0 };
const CENTS = { type: "integer", minimum: 0, description: "Importe en centavos enteros." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

export function projectionOperations(): DocumentedOperation[] {
    return [
        {
            method: "get",
            path: "/grupos/{id}/resumen",
            operationId: "getHouseholdSummary",
            tag: "Hogares",
            summary: "Consultar el resumen de gasto y liquidaciones del hogar desde la proyección de lectura",
            description:
                "Modelo de lectura CQRS derivado de los eventos de dominio (no lee las tablas de escritura): total y conteo de gastos, desglose por categoría y por pagador (total descendente, id ascendente) y liquidaciones por estado con las pendientes (CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW). No incluye saldos netos: eso es GET /grupos/{id}/balances. `from` y `to` acotan solo la sección `expenses` (from <= fecha del gasto < to); `settlements` es el estado vigente. La proyección es EVENTUALMENTE CONSISTENTE: garantiza orden por secuencia, efecto una vez por evento y convergencia tras reinicios, fallos y entregas perdidas (en el peor caso, un intervalo del temporizador); no garantiza lectura de lo escrito (un GET inmediato a un 2xx puede no reflejarlo), igualdad instantánea con el modelo de escritura ni historia anterior a la migración de eventos. `consistency.stale` es true si existen eventos posteriores al checkpoint (cota conservadora: puede serlo por actividad de otros hogares). Un hogar sin eventos relevantes responde con ceros y los cinco estados. No se almacena en caché.",
            public: false,
            success: {
                status: 200,
                schema: "HouseholdSummary",
                description: "Resumen del hogar",
                headers: {
                    "Cache-Control": {
                        description: "Siempre no-store: la proyección avanza con cada evento.",
                        schema: { type: "string", enum: ["no-store"] },
                    },
                },
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(householdSummaryQuerySchema),
        },
    ];
}

export function projectionSchemas(): Record<string, Json> {
    const bucket = (key: string): Json => object({ [key]: UUID, count: COUNT, totalInCents: CENTS });
    return {
        HouseholdSummary: object({
            data: object({
                groupId: UUID,
                expenses: object({
                    count: COUNT,
                    totalInCents: CENTS,
                    byCategory: {
                        type: "array",
                        items: object({
                            categoryId: UUID,
                            categoryName: {
                                type: "string",
                                description: "Nombre vigente en el hogar; `Unknown` si no se puede resolver.",
                            },
                            count: COUNT,
                            totalInCents: CENTS,
                        }),
                    },
                    byPayer: { type: "array", items: bucket("userId") },
                }),
                settlements: object({
                    pendingCount: COUNT,
                    pendingInCents: CENTS,
                    byStatus: {
                        type: "array",
                        description: "Siempre los cinco estados, en el orden del enum, con ceros incluidos.",
                        items: object({
                            status: { type: "string", enum: Object.values(SettlementStatus) },
                            count: COUNT,
                            totalInCents: CENTS,
                        }),
                    },
                }),
                consistency: object({
                    mode: { type: "string", enum: ["eventual"] },
                    stale: {
                        type: "boolean",
                        description:
                            "true si el log tiene eventos posteriores al checkpoint de la proyección (conservador y global).",
                    },
                }),
            }),
        }),
    };
}
