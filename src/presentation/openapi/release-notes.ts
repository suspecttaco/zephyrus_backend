import {
    createReleaseNoteSchema,
    managedReleaseNoteListQuerySchema,
    releaseNoteListQuerySchema,
    releaseNotesSeenSchema,
    updateReleaseNoteSchema,
} from "../schemas/release-note-schemas.js";
import { RELEASE_NOTE_TEXT_MAX_LENGTH } from "../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const DATE = { type: "string", format: "date" };
const DATE_TIME = { type: "string", format: "date-time" };
const TEXT = { type: "string", minLength: 1, maxLength: RELEASE_NOTE_TEXT_MAX_LENGTH };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": { description: "Siempre no-store.", schema: { type: "string", enum: ["no-store"] } },
};

const BASE = "/novedades";
const MANAGED = `${BASE}/gestion`;

const TEXT_RULE = `Texto plano: CRLF pasa a LF y se recorta; después mide de 1 a ${String(RELEASE_NOTE_TEXT_MAX_LENGTH)} caracteres. Admite salto de línea y tabulador; cualquier otro carácter de control responde 400. El servidor no interpreta ni convierte HTML o Markdown.`;

function body(schema: Parameters<typeof toOpenApiSchema>[0]): Json {
    const documented = toOpenApiSchema(schema);
    const props = documented.properties as Record<string, Json>;
    if (Object.hasOwn(props, "text")) props.text = { ...TEXT, description: TEXT_RULE };
    if (Object.hasOwn(props, "date")) props.date = DATE;
    return documented;
}

export function releaseNoteOperations(): DocumentedOperation[] {
    const common = { tag: "Novedades", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listReleaseNotes",
            summary: "Historial de novedades publicadas",
            description:
                "Todas las publicadas, con o sin aviso y también las anteriores a la cuenta, por `date` (la más reciente primero; `order=asc` invierte). Los borradores no aparecen. Cada entrada se identifica por su fecha; no hay número de versión.",
            success: {
                status: 200,
                schema: "ReleaseNotePage",
                description: "Página de novedades",
                headers: NO_STORE,
            },
            errors: [400, 401, 405],
            query: toOpenApiSchema(releaseNoteListQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/pendientes`,
            operationId: "listPendingReleaseNotes",
            summary: "Novedades que aún no se han visto",
            description:
                "Publicadas con aviso cuya primera publicación es posterior a la creación de la cuenta y a la última marca. `data` trae 10 como máximo, la fecha más reciente primero; `through` es la primera publicación más reciente de todas las pendientes (o `null`) y es lo que se envía a `PUT /novedades/vista`.",
            success: {
                status: 200,
                schema: "PendingReleaseNotes",
                description: "Novedades pendientes",
                headers: NO_STORE,
            },
            errors: [400, 401, 405],
        },
        {
            ...common,
            method: "put",
            path: `${BASE}/vista`,
            operationId: "markReleaseNotesSeen",
            summary: "Marcar las novedades como vistas",
            description:
                "Guarda en la cuenta el mayor entre la marca actual y `through` (instante ISO 8601 en UTC, no futuro): repetir o enviar uno anterior no retrocede. No consume el cupo diario de escrituras.",
            success: { status: 204, description: "Marca guardada", headers: NO_STORE },
            errors: [400, 401, 405, 413, 415],
            body: { $ref: "#/components/schemas/MarkReleaseNotesSeenRequest" },
        },
        {
            ...common,
            method: "get",
            path: MANAGED,
            operationId: "listManagedReleaseNotes",
            summary: "Listar borradores y publicadas (administrador del sistema)",
            description: "Por `date`, la más reciente primero (`order=asc` invierte). `estado` filtra.",
            success: {
                status: 200,
                schema: "ManagedReleaseNotePage",
                description: "Página de gestión",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 405],
            query: toOpenApiSchema(managedReleaseNoteListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: MANAGED,
            operationId: "createReleaseNote",
            summary: "Dar de alta una novedad (administrador del sistema)",
            description:
                "Nace en `DRAFT`; `announce` es `true` si se omite. Hay como máximo una novedad por fecha (409 `date_taken`).",
            success: {
                status: 201,
                schema: "ManagedReleaseNote",
                description: "Borrador creado",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 405, 409, 413, 415, 429],
            body: { $ref: "#/components/schemas/CreateReleaseNoteRequest" },
        },
        {
            ...common,
            method: "patch",
            path: `${MANAGED}/{id}`,
            operationId: "updateReleaseNote",
            summary: "Corregir, publicar o retirar una novedad (administrador del sistema)",
            description:
                "Al menos un campo. `status` admite `PUBLISHED` y `DRAFT` (retirar). La primera publicación fija `firstPublishedAt`, que no cambia; después, cambiar `announce` responde 409. Corregir o republicar no vuelve a avisar. Sin cambios efectivos no escribe.",
            success: {
                status: 200,
                schema: "ManagedReleaseNote",
                description: "Novedad actualizada",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 429],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/UpdateReleaseNoteRequest" },
        },
        {
            ...common,
            method: "delete",
            path: `${MANAGED}/{id}`,
            operationId: "deleteReleaseNote",
            summary: "Borrar un borrador (administrador del sistema)",
            description: "Solo borradores: una publicada responde 409 y primero se retira.",
            success: { status: 204, description: "Borrador borrado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 429],
            pathParams: ["id"],
        },
    ];
}

export function releaseNoteSchemas(): Record<string, Json> {
    const page = (item: string): Json =>
        object({
            data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
            page: { type: "integer" },
            limit: { type: "integer" },
            total: { type: "integer" },
            totalPages: { type: "integer" },
        });
    return {
        ReleaseNote: object({ date: DATE, text: TEXT }),
        ReleaseNotePage: page("ReleaseNote"),
        PendingReleaseNotes: object({
            data: { type: "array", maxItems: 10, items: { $ref: "#/components/schemas/ReleaseNote" } },
            through: { ...DATE_TIME, nullable: true },
        }),
        ManagedReleaseNote: object({
            id: { type: "string", format: "uuid" },
            date: DATE,
            text: TEXT,
            status: { type: "string", enum: Object.values(ReleaseNoteStatus) },
            announce: { type: "boolean" },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
            firstPublishedAt: { ...DATE_TIME, nullable: true },
        }),
        ManagedReleaseNotePage: page("ManagedReleaseNote"),
        MarkReleaseNotesSeenRequest: {
            ...toOpenApiSchema(releaseNotesSeenSchema),
            properties: { through: DATE_TIME },
        },
        CreateReleaseNoteRequest: body(createReleaseNoteSchema),
        UpdateReleaseNoteRequest: body(updateReleaseNoteSchema),
    };
}
