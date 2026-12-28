import { feedbackListQuerySchema, feedbackStatusSchema, sendFeedbackSchema } from "../schemas/feedback-schemas.js";
import { FEEDBACK_USER_AGENT_MAX_LENGTH } from "../../domain/entities/feedback.js";
import { FeedbackStatus, FeedbackType } from "../../domain/enums.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const TYPE = { type: "string", enum: Object.values(FeedbackType) };
const STATUS = { type: "string", enum: Object.values(FeedbackStatus) };
const SCREEN = { type: "integer", nullable: true };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: los comentarios son privados.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const BASE = "/comentarios";

function buildSendBody(): Json {
    const body = toOpenApiSchema(sendFeedbackSchema);
    const props = body.properties as Record<string, Json>;
    props.message = {
        type: "string",
        minLength: 10,
        maxLength: 2000,
        description:
            "Se recorta y los saltos CRLF pasan a LF antes de medir. Admite salto de línea y tabulador; cualquier otro carácter de control responde 400.",
    };
    return body;
}

export function feedbackOperations(): DocumentedOperation[] {
    const common = { tag: "Comentarios", public: false } as const;
    return [
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "sendFeedback",
            summary: "Enviar un comentario o reportar un problema",
            description: `Cualquier rol. El autor sale del token; \`page\` es la ruta de la pantalla, sin query ni fragmento (máximo 200), \`appVersion\` tiene de 1 a 20 caracteres y \`screenWidth\`/\`screenHeight\` son el tamaño de la ventana en píxeles (1 a 10000), todos opcionales. El navegador se toma de la cabecera User-Agent (recortada a ${String(FEEDBACK_USER_AGENT_MAX_LENGTH)}). No se guarda la IP. Máximo 5 envíos por hora y 20 por 24 horas por usuario, y 30 por hora por IP: al exceder, 429 con \`Retry-After\`. Los cuerpos rechazados no cuentan.`,
            success: { status: 201, schema: "FeedbackReceipt", description: "Comentario guardado", headers: NO_STORE },
            errors: [400, 401, 405, 413, 415, 429],
            body: { $ref: "#/components/schemas/SendFeedbackRequest" },
        },
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listFeedback",
            summary: "Listar los comentarios recibidos (administrador del sistema)",
            description:
                "Por fecha de creación, los más recientes primero (`order=asc` invierte), con desempate por id. `estado` y `tipo` filtran.",
            success: { status: 200, schema: "FeedbackPage", description: "Página de comentarios", headers: NO_STORE },
            errors: [400, 401, 403, 405],
            query: toOpenApiSchema(feedbackListQuerySchema),
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}`,
            operationId: "updateFeedbackStatus",
            summary: "Cambiar el estado de un comentario (administrador del sistema)",
            description:
                "Cualquier cambio de estado es válido y fija `statusChangedAt`; repetir el actual responde 200 sin modificar nada. Un id inexistente o mal formado responde 404.",
            success: { status: 200, schema: "Feedback", description: "Comentario actualizado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/UpdateFeedbackStatusRequest" },
        },
    ];
}

export function feedbackSchemas(): Record<string, Json> {
    return {
        Feedback: object({
            id: UUID,
            type: TYPE,
            message: { type: "string", minLength: 10, maxLength: 2000 },
            page: { type: "string", nullable: true },
            appVersion: { type: "string", nullable: true },
            userAgent: { type: "string", nullable: true, maxLength: FEEDBACK_USER_AGENT_MAX_LENGTH },
            screenWidth: SCREEN,
            screenHeight: SCREEN,
            status: STATUS,
            createdAt: DATE_TIME,
            statusChangedAt: { ...DATE_TIME, nullable: true },
            author: object({ id: UUID, name: { type: "string" }, email: { type: "string", format: "email" } }),
        }),
        FeedbackReceipt: object({ id: UUID, type: TYPE, status: STATUS, createdAt: DATE_TIME }),
        FeedbackPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/Feedback" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
        SendFeedbackRequest: buildSendBody(),
        UpdateFeedbackStatusRequest: toOpenApiSchema(feedbackStatusSchema),
    };
}
