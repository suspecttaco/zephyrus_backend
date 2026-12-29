import { INVITATION_ROLES } from "../../domain/entities/household-invitation.js";
import { createInvitationSchema, invitationCodeSchema } from "../schemas/invitation-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const TEXT = { type: "string" };
const DATE_TIME = { type: "string", format: "date-time" };
const ROLE = { type: "string", enum: [...INVITATION_ROLES] };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: la respuesta lleva datos de invitaciones.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const MANAGERS =
    "Solo un administrador del hogar (`GROUP_ADMIN` con cuenta no Lectora); los demás reciben los mismos 403 y 404 que al gestionar miembros.";

const CODE_RULES =
    "El código se envía en el cuerpo y se lee sin distinguir mayúsculas, ignorando espacios y guiones y leyendo `O` como `0` e `I`/`L` como `1`. Un código mal formado, inexistente, vencido, revocado, usado, de un hogar eliminado o creado por quien ya no administra el hogar responde el mismo 404 `invitation_not_available`. Consultar y aceptar suman en un mismo freno por usuario y por IP (`/64` en IPv6), con topes por hora configurables en el servidor; al exceder, 429 `too_many_requests` con `Retry-After`.";

export function invitationOperations(): DocumentedOperation[] {
    const common = { tag: "Invitaciones", public: false } as const;
    const home = "/grupohogares/{id}/invitaciones";
    return [
        {
            ...common,
            method: "post",
            path: home,
            operationId: "createInvitation",
            summary: "Crear una invitación de un solo uso al hogar",
            description: `${MANAGERS} \`role\` es \`MEMBER\` (por defecto) o \`READER\`. El código solo aparece en esta respuesta (se guarda su hash); vence a los 7 días y sirve para una persona. Con 10 invitaciones vigentes (\`household_invitations\`) o 20 miembros (\`household_members\`) responde 409 \`limit_reached\`.`,
            success: { status: 201, schema: "NewInvitation", description: "Invitación creada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 429],
            pathParams: ["id"],
            body: toOpenApiSchema(createInvitationSchema),
        },
        {
            ...common,
            method: "get",
            path: home,
            operationId: "listInvitations",
            summary: "Listar las invitaciones vigentes de un hogar",
            description: `${MANAGERS} De la más nueva a la más antigua y sin código.`,
            success: { status: 200, schema: "InvitationList", description: "Invitaciones", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "delete",
            path: `${home}/{invitationId}`,
            operationId: "revokeInvitation",
            summary: "Revocar una invitación",
            description: `${MANAGERS} Responde 204 también si ya estaba revocada, usada o vencida; 404 si no es de este hogar.`,
            success: { status: 204, description: "Invitación revocada", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id", "invitationId"],
        },
        {
            ...common,
            method: "post",
            path: "/invitaciones/consultar",
            operationId: "previewInvitation",
            summary: "Consultar una invitación antes de aceptarla",
            description: `Cualquier rol; no cambia nada ni consume el cupo diario de escritura. ${CODE_RULES}`,
            success: {
                status: 200,
                schema: "InvitationPreview",
                description: "Hogar, quién invita y rol",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405, 413, 415, 429],
            body: toOpenApiSchema(invitationCodeSchema),
        },
        {
            ...common,
            method: "post",
            path: "/invitaciones/aceptar",
            operationId: "acceptInvitation",
            summary: "Aceptar una invitación y entrar al hogar",
            description: `Cualquier rol, incluida la cuenta Lectora, que dentro del hogar solo podrá leer. Es la única forma de entrar a un hogar. Quien ya la usó y sigue siendo miembro recibe 200; quien ya es miembro y envía un código vigente, 409 \`conflict\` sin consumirlo; con la persona en 10 hogares (\`households\`) o el hogar con 20 miembros (\`household_members\`), 409 \`limit_reached\` sin consumirlo. ${CODE_RULES}`,
            success: { status: 200, schema: "Group", description: "Hogar al que se entró", headers: NO_STORE },
            errors: [400, 401, 404, 405, 409, 413, 415, 429],
            body: toOpenApiSchema(invitationCodeSchema),
        },
    ];
}

export function invitationSchemas(): Record<string, Json> {
    const fields = { id: UUID, role: ROLE, createdAt: DATE_TIME, expiresAt: DATE_TIME };
    return {
        NewInvitation: object({ ...fields, code: { type: "string", example: "7KQ4-M2XD-9RTA" } }),
        InvitationList: object({
            data: { type: "array", items: object({ ...fields, createdBy: object({ userId: UUID, name: TEXT }) }) },
        }),
        InvitationPreview: object({
            household: object({ name: TEXT }),
            invitedBy: object({ name: TEXT }),
            role: ROLE,
            expiresAt: DATE_TIME,
            alreadyMember: { type: "boolean" },
        }),
    };
}
