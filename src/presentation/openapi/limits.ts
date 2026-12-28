import { LIMITED_RESOURCES } from "../../domain/errors.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../application/resource-limits.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const COUNT = { type: "integer", minimum: 0 };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: el uso cambia con cada alta.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const CAPS = LIMITED_RESOURCES.map((resource) => `\`${resource}\` ${String(DEFAULT_RESOURCE_LIMITS[resource])}`).join(
    ", ",
);

export function limitsOperations(): DocumentedOperation[] {
    const common = { tag: "Límites", public: false, method: "get" } as const;
    return [
        {
            ...common,
            path: "/limites",
            operationId: "getUserLimits",
            summary: "Consultar el uso y los topes propios",
            description: `Cualquier rol. \`writes\` es el cupo de escrituras de las últimas 24 horas (\`null\` si está desactivado); \`resources\` lleva los recursos de ámbito usuario. La consulta no consume cupo. Topes: ${CAPS}. Al rebasar un tope, el alta responde 409 \`limit_reached\` con \`resource\` y \`limit\` en \`details\`; al agotar el cupo, cualquier POST, PUT, PATCH o DELETE (salvo \`/auth/*\`, el borrado de usuarios, las vistas previas de compras a plazos y el marcado de notificaciones leídas) responde 429 \`write_quota_exceeded\` con \`Retry-After\`.`,
            success: { status: 200, schema: "UserLimits", description: "Uso actual", headers: NO_STORE },
            errors: [400, 401, 405],
        },
        {
            ...common,
            path: "/grupos/{id}/limites",
            operationId: "getHouseholdLimits",
            summary: "Consultar el uso y los topes de un hogar",
            description:
                "Cualquier miembro del hogar, con los mismos permisos y errores que leerlo. La consulta no consume cupo.",
            success: { status: 200, schema: "HouseholdLimits", description: "Uso actual", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
        },
    ];
}

export function limitsSchemas(): Record<string, Json> {
    const resources = {
        type: "array",
        items: object({ resource: { type: "string", enum: [...LIMITED_RESOURCES] }, used: COUNT, limit: COUNT }),
    };
    return {
        UserLimits: object({
            writes: {
                ...object({ used: COUNT, limit: COUNT, resetInSeconds: COUNT }),
                nullable: true,
            },
            resources,
        }),
        HouseholdLimits: object({ resources }),
    };
}
