import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import converter from "openapi-to-postmanv2";
import { REALTIME_OPERATION, buildOpenApiDocument, OPENAPI_OPERATIONS } from "../src/presentation/openapi/openapi.js";
import type { OpenApiDocument } from "../src/presentation/openapi/openapi.js";

// El documento viene de openapi-to-postmanv2 (sin tipos) y se recorre como JSON arbitrario.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

export interface PostmanItem {
    id: string;
    name: string;
    item?: PostmanItem[];
    request: {
        method: string;
        url: { raw: string; host: string[]; path: string[]; variable: { key: string }[] };
        auth?: { type: string };
        body?: { mode: string; raw: string };
    };
    event?: { listen: string; script: { exec: string[] } }[];
}

export interface PostmanCollection {
    info: { _postman_id: string; name: string; description: string; schema: string };
    item: PostmanItem[];
    auth: { type: string; bearer: { key: string; value: string; type: string }[] };
    variable: { key: string; value: string; type: string }[];
}

export interface PostmanEnvironment {
    id: string;
    name: string;
    values: { key: string; value: string; type: string; enabled: boolean }[];
    _postman_variable_scope: "environment";
    _postman_exported_using: string;
}

const API_PREFIX = ["api", "v1"];
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_OPERATIONS = new Set(["/auth/login", "/auth/register", "/auth/refresh-token"]);
const SAVE_TOKEN_SCRIPT = [
    "const session = pm.response.json();",
    "if (pm.response.code < 300 && session.accessToken) {",
    '    pm.collectionVariables.set("accessToken", session.accessToken);',
    '    pm.environment.set("accessToken", session.accessToken);',
    "    if (session.refreshToken) {",
    '        const previous = pm.collectionVariables.get("refreshToken");',
    '        if (previous) pm.collectionVariables.set("previousRefreshToken", previous);',
    '        pm.collectionVariables.set("refreshToken", session.refreshToken);',
    '        pm.environment.set("refreshToken", session.refreshToken);',
    "    }",
    "}",
];
const REFRESH_PATH = "/auth/refresh-token";
const REVOKE_PATH = "/auth/refresh-token/revoke";
const REQUEST_NAMES: Record<string, string> = {
    [REFRESH_PATH]: "Renovar sesion",
    [REVOKE_PATH]: "Revocar sesion",
};
const REUSE_FOLDER = "Ejemplo: reuso de refresh token";

function refreshBody(variable: string): Json {
    return {
        mode: "raw",
        raw: JSON.stringify({ refreshToken: `{{${variable}}}` }, null, 2),
        options: { raw: { language: "json" } },
    };
}

function reuseFolder(): Json {
    const request = (name: string, variable: string, description: string): Json => ({
        id: stableId(`reuse ${name}`),
        name,
        request: {
            method: "POST",
            auth: { type: "noauth" },
            header: [{ key: "Content-Type", value: "application/json" }],
            body: refreshBody(variable),
            url: {
                raw: `{{baseUrl}}/${[...API_PREFIX, "auth", "refresh-token"].join("/")}`,
                host: ["{{baseUrl}}"],
                path: [...API_PREFIX, "auth", "refresh-token"],
                query: [],
                variable: [],
            },
            description,
        },
    });
    return {
        id: stableId(`folder ${REUSE_FOLDER}`),
        name: REUSE_FOLDER,
        description:
            "Secuencia de demostración: 1) inicia sesión, 2) usa «Renovar sesion» una vez, 3) envía aquí el token anterior pasados más de 10 s. La reutilización revoca toda la familia (401) y el token nuevo también deja de servir.",
        item: [
            request(
                "Reutilizar el refresh token anterior",
                "previousRefreshToken",
                "Token ya consumido por la última renovación. Dentro de los primeros 10 s responde 409 (carrera); después, 401 y la familia entera queda revocada.",
            ),
            request(
                "Renovar con el token vigente tras el reuso",
                "refreshToken",
                "Tras una reutilización detectada responde 401: hay que iniciar sesión de nuevo.",
            ),
        ],
    };
}

function stableId(seed: string): string {
    const hex = createHash("sha1").update(seed).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function resolveRef(doc: OpenApiDocument, ref: string): Json {
    return ref
        .replace(/^#\//, "")
        .split("/")
        .reduce<Json>((node, part) => node[part] as Json, doc as unknown as Json);
}

function exampleOf(doc: OpenApiDocument, schema: Json | undefined, depth = 0): unknown {
    if (!schema || depth > 6) return null;
    if (typeof schema.$ref === "string") return exampleOf(doc, resolveRef(doc, schema.$ref), depth + 1);
    if (schema.example !== undefined) return schema.example;
    if (schema.default !== undefined) return schema.default;
    if (Array.isArray(schema.enum)) return schema.enum[0];
    const branches = (schema.oneOf ?? schema.anyOf) as Json[] | undefined;
    if (branches?.length) return exampleOf(doc, branches[0], depth + 1);
    if (Array.isArray(schema.allOf)) {
        const parts = (schema.allOf as Json[]).map((part) => exampleOf(doc, part, depth + 1));
        return Object.assign({}, ...parts.filter((part) => part !== null && typeof part === "object"));
    }
    switch (schema.type) {
        case "object": {
            const props = (schema.properties ?? {}) as Record<string, Json>;
            const required = new Set((schema.required ?? []) as string[]);
            const out: Json = {};
            for (const [key, value] of Object.entries(props)) {
                if (required.has(key)) out[key] = exampleOf(doc, value, depth + 1);
            }
            return out;
        }
        case "array":
            return [exampleOf(doc, schema.items as Json, depth + 1)];
        case "integer":
        case "number":
            return typeof schema.minimum === "number" ? schema.minimum : 1;
        case "boolean":
            return false;
        default:
            return stringExample(schema);
    }
}

function stringExample(schema: Json): string {
    switch (schema.format) {
        case "uuid":
            return PLACEHOLDER_ID;
        case "date-time":
            return "2026-01-01T00:00:00.000Z";
        case "date":
            return "2026-01-01";
        case "email":
            return "ana@example.com";
        default: {
            const min = typeof schema.minLength === "number" ? schema.minLength : 0;
            return "string".padEnd(min, "x");
        }
    }
}

function paramList(doc: OpenApiDocument, operation: Json, location: string): Json[] {
    return ((operation.parameters ?? []) as Json[])
        .map((param) => (typeof param.$ref === "string" ? resolveRef(doc, param.$ref) : param))
        .filter((param) => param.in === location);
}

function plainValue(value: unknown): string {
    return typeof value === "string" ? value : JSON.stringify(value);
}

function rewriteRequest(doc: OpenApiDocument, request: Json, operation: Json, path: string): void {
    const segments = path
        .split("/")
        .filter(Boolean)
        .map((part) => part.replace(/^\{(.+)\}$/, ":$1"));
    const query = paramList(doc, operation, "query").map((param) => ({
        key: param.name as string,
        value: plainValue(exampleOf(doc, param.schema as Json)),
        disabled: param.required !== true,
    }));
    const variable = paramList(doc, operation, "path").map((param) => ({
        key: param.name as string,
        value: plainValue(exampleOf(doc, param.schema as Json)),
        description: param.description as string | undefined,
    }));
    const fullPath = [...API_PREFIX, ...segments];
    const queryString = query.filter((entry) => !entry.disabled).map((entry) => `${entry.key}=${entry.value}`);
    request.url = {
        raw: `{{baseUrl}}/${fullPath.join("/")}${queryString.length ? `?${queryString.join("&")}` : ""}`,
        host: ["{{baseUrl}}"],
        path: fullPath,
        query,
        variable,
    };
    const description = (operation.description ?? operation.summary) as string | undefined;
    if (description) request.description = description;
    else delete request.description;

    const requestBody = operation.requestBody as { content?: Record<string, { schema?: Json }> } | undefined;
    const body = requestBody?.content?.["application/json"]?.schema;
    if (body) {
        request.body = {
            mode: "raw",
            raw: JSON.stringify(exampleOf(doc, body), null, 2),
            options: { raw: { language: "json" } },
        };
    } else {
        delete request.body;
    }
}

function walk(items: Json[], visit: (item: Json) => void): void {
    for (const item of items) {
        if (Array.isArray(item.item)) walk(item.item as Json[], visit);
        else visit(item);
    }
}

function opKey(method: string, path: string): string {
    return `${method.toUpperCase()} ${path.replace(/:(\w+)/g, "{$1}")}`;
}

function convert(doc: OpenApiDocument): Promise<Json> {
    return new Promise((resolvePromise, reject) => {
        converter.convert(
            { type: "json", data: doc },
            { folderStrategy: "Tags", requestParametersResolution: "Example", exampleParametersResolution: "Example" },
            (error, result) => {
                if (error) reject(error);
                else if (!result.result || !result.output?.length) {
                    reject(new Error(`openapi-to-postmanv2 failed: ${result.reason ?? "no output"}`));
                } else resolvePromise(result.output[0].data as Json);
            },
        );
    });
}

export async function buildPostmanCollection(source: OpenApiDocument): Promise<PostmanCollection> {
    const doc = structuredClone(source);
    doc.servers = [{ url: "{{baseUrl}}" }];
    // Postman no abre WebSockets desde una petición REST: el canal se documenta en OpenAPI y en el README.
    const { [REALTIME_OPERATION.path]: _realtime, ...httpPaths } = doc.paths;
    doc.paths = httpPaths;
    doc.tags = doc.tags.filter((tag) => tag.name !== REALTIME_OPERATION.tag);
    const converted = await convert(doc);
    const publicOps = new Set(
        OPENAPI_OPERATIONS.filter((op) => op.public && !op.metricsToken).map((op) => opKey(op.method, op.path)),
    );
    const metricsOps = new Set(
        OPENAPI_OPERATIONS.filter((op) => op.metricsToken).map((op) => opKey(op.method, op.path)),
    );

    walk(converted.item as Json[], (item) => {
        const request = item.request as Json;
        const method = request.method as string;
        const rawPath = (request.url as { path: string[] }).path.join("/");
        const docPath = `/${rawPath.replace(/:(\w+)/g, "{$1}")}`;
        const operation = (doc.paths[docPath] as Json | undefined)?.[method.toLowerCase()] as Json | undefined;
        if (!operation) throw new Error(`conversion produced an unknown operation ${method} ${docPath}`);
        rewriteRequest(doc, request, operation, docPath);
        if (docPath === REFRESH_PATH || docPath === REVOKE_PATH) request.body = refreshBody("refreshToken");
        delete request.name;
        if (REQUEST_NAMES[docPath]) item.name = REQUEST_NAMES[docPath];
        if (publicOps.has(opKey(method, docPath))) request.auth = { type: "noauth" };
        else if (metricsOps.has(opKey(method, docPath))) {
            request.auth = { type: "bearer", bearer: [{ key: "token", value: "{{metricsToken}}", type: "string" }] };
        } else delete request.auth;
        delete item.response;
        item.id = stableId(opKey(method, docPath));
        item.event = SESSION_OPERATIONS.has(docPath)
            ? [{ listen: "test", script: { type: "text/javascript", exec: SAVE_TOKEN_SCRIPT } }]
            : [];
        if (!(item.event as unknown[]).length) delete item.event;
    });
    const prune = (items: Json[]): void => {
        for (const item of items) {
            if (Array.isArray(item.item)) {
                item.id = stableId(`folder ${String(item.name)}`);
                prune(item.item as Json[]);
            }
        }
    };
    prune(converted.item as Json[]);
    (converted.item as Json[]).push(reuseFolder());

    return {
        info: {
            _postman_id: stableId(`${doc.info.title} ${doc.info.version}`),
            name: doc.info.title,
            description: doc.info.description,
            schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        },
        item: converted.item as PostmanItem[],
        auth: { type: "bearer", bearer: [{ key: "token", value: "{{accessToken}}", type: "string" }] },
        variable: [
            { key: "baseUrl", value: "http://localhost:3000", type: "string" },
            { key: "accessToken", value: "", type: "string" },
            { key: "refreshToken", value: "", type: "string" },
            { key: "previousRefreshToken", value: "", type: "string" },
            { key: "metricsToken", value: "", type: "string" },
        ],
    };
}

export function buildPostmanEnvironment(): PostmanEnvironment {
    return {
        id: stableId("sgfpc environment"),
        name: "sgfpc local",
        values: [
            { key: "baseUrl", value: "http://localhost:3000", type: "default", enabled: true },
            { key: "accessToken", value: "", type: "secret", enabled: true },
            { key: "refreshToken", value: "", type: "secret", enabled: true },
            { key: "previousRefreshToken", value: "", type: "secret", enabled: true },
            { key: "metricsToken", value: "", type: "secret", enabled: true },
        ],
        _postman_variable_scope: "environment",
        _postman_exported_using: "scripts/export-postman.ts",
    };
}

export const POSTMAN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "postman");
export const COLLECTION_FILE = resolve(POSTMAN_DIR, "sgfpc.postman_collection.json");
export const ENVIRONMENT_FILE = resolve(POSTMAN_DIR, "sgfpc.postman_environment.json");

export function serialize(value: unknown): string {
    return `${JSON.stringify(value, null, 2)}\n`;
}

async function main(): Promise<void> {
    const collection = serialize(await buildPostmanCollection(buildOpenApiDocument()));
    const environment = serialize(buildPostmanEnvironment());
    mkdirSync(POSTMAN_DIR, { recursive: true });
    // Escritura atómica: un fallo a medias no deja una colección truncada.
    for (const [file, text] of [
        [COLLECTION_FILE, collection],
        [ENVIRONMENT_FILE, environment],
    ] as const) {
        writeFileSync(`${file}.tmp`, text);
        renameSync(`${file}.tmp`, file);
    }
    console.log(`Postman collection and environment written to ${POSTMAN_DIR}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}
