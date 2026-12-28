import {
    CONTACT_STATES,
    contactListQuerySchema,
    createContactSchema,
    updateContactSchema,
} from "../schemas/contact-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: la agenda es personal y cambia con cada operación.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const NOT_FOUND_NOTE =
    "Un contacto de otro usuario, uno inexistente y un id mal formado responden igual (404), también al administrador del sistema.";

const BASE = "/contactos";

export function contactOperations(): DocumentedOperation[] {
    const common = { tag: "Contactos", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listContacts",
            summary: "Listar los contactos del usuario autenticado, por nombre",
            description: `Solo los propios. \`estado\` es ${CONTACT_STATES.join(" o ")} (ACTIVE por omisión); \`buscar\` es una subcadena del nombre o del correo que no distingue mayúsculas ni acentos (la ñ sí es distinta de la n); \`sortBy\` admite name y createdAt, con desempate por id.`,
            success: { status: 200, schema: "ContactPage", description: "Página de contactos", headers: NO_STORE },
            errors: [400, 401, 405],
            query: toOpenApiSchema(contactListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createContact",
            summary: "Crear un contacto privado",
            description:
                "`name` tiene de 1 a 100 caracteres; `email` es opcional y se guarda en minúsculas. El correo no se compara con los usuarios registrados ni vincula al contacto con una cuenta. Un correo ya usado por otro contacto del usuario (activo o archivado), un nombre ya usado por un contacto activo o superar 200 activos o 1000 totales responden 409.",
            success: { status: 201, schema: "Contact", description: "Contacto creado", headers: NO_STORE },
            errors: [400, 401, 403, 405, 409, 413, 415],
            body: { $ref: "#/components/schemas/CreateContactRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getContact",
            summary: "Consultar un contacto propio",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "Contact", description: "Contacto", headers: NO_STORE },
            errors: [401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}`,
            operationId: "updateContact",
            summary: "Editar el nombre o el correo de un contacto propio",
            description: `Al menos un campo; \`email: null\` quita el correo. Un contacto archivado, un duplicado o cambiar el correo con deudas abiertas responden 409. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "Contact", description: "Contacto actualizado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/UpdateContactRequest" },
        },
        {
            ...common,
            method: "delete",
            path: `${BASE}/{id}`,
            operationId: "deleteContact",
            summary: "Borrar un contacto propio que nunca se usó en una deuda",
            description: `Borrado físico. Un contacto con deudas en su historial responde 409: se archiva en su lugar. ${NOT_FOUND_NOTE}`,
            success: { status: 204, description: "Contacto borrado", headers: NO_STORE },
            errors: [401, 403, 404, 405, 409],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/archivar`,
            operationId: "archiveContact",
            summary: "Archivar un contacto propio",
            description: `Sale del listado por defecto y se conserva para el historial. Repetir la acción o archivar con deudas abiertas responde 409. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "Contact", description: "Contacto archivado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/restaurar`,
            operationId: "restoreContact",
            summary: "Restaurar un contacto archivado",
            description: `Respeta la unicidad del nombre entre activos y el límite de 200 activos. Restaurar uno activo, un nombre ya tomado o el límite responden 409. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "Contact", description: "Contacto restaurado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
    ];
}

export function contactSchemas(): Record<string, Json> {
    return {
        Contact: object({
            id: UUID,
            name: { type: "string", minLength: 1, maxLength: 100 },
            email: { type: "string", format: "email", nullable: true },
            archived: { type: "boolean" },
            archivedAt: { ...DATE_TIME, nullable: true },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        ContactPage: object({
            data: { type: "array", items: { $ref: "#/components/schemas/Contact" } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        }),
        CreateContactRequest: toOpenApiSchema(createContactSchema),
        UpdateContactRequest: toOpenApiSchema(updateContactSchema),
    };
}
