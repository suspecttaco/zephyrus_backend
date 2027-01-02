import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { buildOpenApiDocument, OPENAPI_OPERATIONS } from "../src/presentation/openapi/openapi.js";
import type { DocumentedOperation } from "../src/presentation/openapi/openapi.js";
import { rejectUnknownQuery } from "../src/presentation/query-guard.js";
import { collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

type Json = Record<string, unknown>;
interface Detail {
    field: string;
    message: string;
}

const document = buildOpenApiDocument() as unknown as { components: { schemas: Record<string, Json> } };

function deref(schema: Json): Json {
    const ref = schema.$ref;
    return typeof ref === "string" ? deref(document.components.schemas[ref.split("/").pop() ?? ""]) : schema;
}

function variantsOf(operation: DocumentedOperation): Json[] {
    const body = deref(operation.body ?? {});
    return Array.isArray(body.oneOf) ? (body.oneOf as Json[]).map(deref) : [body];
}

const propsOf = (variant: Json): Record<string, Json> => (variant.properties ?? {}) as Record<string, Json>;
const requiredOf = (variant: Json): string[] => (variant.required ?? []) as string[];

// Los cuerpos de unión se despachan por un campo (splitType, estado) o, sin él, caen en la variante de edición.
function skeletonOf(variant: Json, isUnion: boolean): Json {
    const skeleton: Json = {};
    for (const [name, schema] of Object.entries(propsOf(variant))) {
        const values = schema.enum as unknown[] | undefined;
        if (values && (requiredOf(variant).includes(name) || values.length === 1)) skeleton[name] = values[0];
    }
    if (isUnion && requiredOf(variant).length === 0) skeleton.notes = "x";
    return skeleton;
}

function sample(schema: Json): unknown {
    const resolved = deref(schema);
    if (Array.isArray(resolved.oneOf)) return sample(resolved.oneOf[0] as Json);
    if (Array.isArray(resolved.enum)) return resolved.enum[0];
    switch (resolved.type) {
        case "object": {
            const props = propsOf(resolved);
            const names = requiredOf(resolved).length > 0 ? requiredOf(resolved) : Object.keys(props).slice(0, 1);
            return Object.fromEntries(names.map((name) => [name, sample(props[name])]));
        }
        case "array":
            return [sample(resolved.items as Json)];
        case "integer":
            return 1;
        case "boolean":
            return true;
        default:
            if (resolved.format === "uuid") return randomUUID();
            if (resolved.format === "email") return "sample@example.com";
            if (resolved.format === "date-time") return new Date().toISOString();
            if (resolved.format === "date") return "2026-01-15";
            if (resolved.pattern === "^[0-9a-f]{64}$") return "0".repeat(64);
            if (resolved.minLength === 10) return "motivo suficiente";
            return resolved.minLength === 8 ? "abcdefg1" : "x";
    }
}

const concrete = (path: string, value: () => string = randomUUID): string =>
    `/api/v1${path.replace(/\{[^}]+\}/g, () => value())}`;

const label = (operation: DocumentedOperation): string => `${operation.method.toUpperCase()} ${operation.path}`;

const WITH_BODY = OPENAPI_OPERATIONS.filter((operation) => operation.body !== undefined);
const PROTECTED = OPENAPI_OPERATIONS.filter((operation) => !operation.public);

const MASS_KEYS = [
    "id",
    "ownerId",
    "createdBy",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "passwordHash",
    "isAdmin",
    "role",
    "status",
    "userId",
];

const EMPTY_BODY_OK = [
    "POST /auth/account-deletion",
    "POST /auth/email-verification",
    "POST /auth/google/unlink",
    "POST /auth/logout",
    "POST /auth/refresh-token/revoke",
    "POST /compras-plazos/{id}/cancelar",
    "POST /contactos/{id}/archivar",
    "POST /contactos/{id}/restaurar",
    "POST /deudas-personales/{id}/anular",
    "POST /deudas-hogar/{id}/anular",
    "POST /deudas-hogar/{id}/retirar-disputa",
    "PATCH /liquidaciones/{id}/calculada_pendiente",
    "PATCH /liquidaciones/{id}/notificada",
    "PATCH /liquidaciones/{id}/pagada_en_revision",
    "PATCH /liquidaciones/{id}/verificada_liquidada",
    "PATCH /liquidaciones/{id}/anulada",
    "PATCH /notificaciones/{id}/leida",
    "PATCH /notificaciones/leidas",
    "POST /prestamos/{id}/liquidar",
    "POST /grupohogares/{id}/invitaciones",
];

const AT_LEAST_ONE = [
    "PATCH /usuarios/{id}",
    "PATCH /usuarios/{id}/preferencias",
    "PATCH /grupohogares/{id}",
    "PATCH /gastos/{id}",
    "PATCH /liquidaciones/{id}",
    "PATCH /compras-plazos/{id}",
    "POST /compras-plazos/{id}/simular",
    "PATCH /contactos/{id}",
    "PATCH /novedades/gestion/{id}",
    "POST /auth/refresh-token",
];

const WITH_QUERY_SCHEMA = [
    "GET /items",
    "GET /auth/google/callback",
    "GET /usuarios",
    "GET /grupohogares",
    "GET /grupos/{id}/libreta",
    "GET /categoriagastos",
    "GET /gastos",
    "GET /participaciongastos",
    "GET /liquidaciones",
    "GET /presupuestos",
    "GET /prestamos",
    "GET /prestamos/{id}/abonos",
    "GET /inversiones",
    "GET /inversiones/{id}/aportes",
    "GET /inversiones/{id}/rendimientos",
    "GET /listas-compras",
    "GET /listas-compras/{id}/items",
    "GET /contactos",
    "GET /comentarios",
    "GET /novedades",
    "GET /novedades/gestion",
    "GET /soporte/solicitudes",
    "GET /pagos-recurrentes",
    "GET /pagos-recurrentes/ocurrencias",
    "GET /deudas-personales",
    "GET /deudas-personales/{id}/cobros",
    "GET /deudas-hogar",
    "GET /deudas-hogar/resumen",
    "GET /deudas-hogar/{id}/cobros",
    "GET /grupos/{id}/mi-parte/detalle",
    "GET /cuentas/cortes",
    "GET /cuentas/{id}/pagos",
    "GET /cuentas/{accountId}/movimientos",
    "GET /movimientos",
    "GET /cuentas/{id}/ciclos",
    "GET /tablero",
    "GET /compras-plazos",
    "GET /notificaciones",
    "GET /eventos",
    "GET /bitacora",
    "GET /grupos/{id}/resumen",
    "GET /reportes/balance",
    "GET /reportes/distribucion-gastos",
    "GET /reportes/personal/distribucion-gastos",
    "GET /reportes/gasto-vs-presupuesto",
    "GET /reportes/analitica",
    "GET /reportes/mensual",
    "GET /reportes/exportar/excel",
    "GET /reportes/exportar/pdf",
    "GET /reportes/exportar/csv",
];

// Sin parametros ni cuerpo: la sonda de salud y la ruta de metricas (solo montada con METRICS_TOKEN).
const QUERY_EXEMPT = ["GET /health", "GET /metricas/rendimiento", "GET /auth/google/callback"];

let app: RbacApp;
let token: string;

before(async () => {
    app = await startRbacApp();
    const admin = await app.addUser(UserRole.SYSTEM_ADMIN, "admin@example.com");
    token = await app.tokenOf(admin);
});

after(async () => {
    await app.close();
});

async function freshToken(): Promise<string> {
    return app.tokenOf(await app.addUser(UserRole.MEMBER, `${randomUUID()}@example.com`));
}

interface Outcome {
    status: number;
    text: string;
    details: Detail[];
}

function detailsOf(text: string): Detail[] {
    try {
        return (JSON.parse(text) as { error?: { details?: Detail[] } }).error?.details ?? [];
    } catch {
        return [];
    }
}

async function call(
    operation: DocumentedOperation,
    options: { body?: unknown; rawBody?: string; path?: string; token?: string | null } = {},
): Promise<Outcome> {
    const path = options.path ?? concrete(operation.path);
    // El cierre de sesion revoca el token con el que se llama: cada peticion usa uno nuevo para no invalidar el compartido.
    const own = operation.path === "/auth/logout" ? await freshToken() : token;
    const authToken = options.token === null ? undefined : (options.token ?? own);
    const response = await app.send(operation.method.toUpperCase(), path, {
        token: operation.public ? undefined : authToken,
        body: options.body,
        rawBody: options.rawBody,
    });
    const text = await response.text();
    return { status: response.status, text, details: detailsOf(text) };
}

function expectRejected(outcome: Outcome, field: string, context: string): void {
    assert.equal(outcome.status, 400, `${context}: ${outcome.text}`);
    assert.ok(
        outcome.details.some((detail) => detail.field === field || detail.field.startsWith(`${field}.`)),
        `${context}: sin detalle para ${field}: ${outcome.text}`,
    );
}

void test("el documento declara cada cuerpo y variante sin propiedades adicionales y 400 en toda operación salvo la sonda", () => {
    assert.equal(WITH_BODY.length, 95);
    for (const operation of WITH_BODY) {
        for (const variant of variantsOf(operation)) {
            assert.equal(variant.additionalProperties, false, label(operation));
        }
    }
    const document400 = buildOpenApiDocument() as unknown as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    for (const operation of OPENAPI_OPERATIONS) {
        const declared = "400" in document400.paths[operation.path][operation.method].responses;
        assert.equal(
            declared,
            !["getHealth", "getPerformanceMetrics", "completeGoogleSignIn"].includes(operation.operationId),
            label(operation),
        );
    }
});

void test("una clave desconocida en el cuerpo da 400 con su nombre en cada operación y variante", async () => {
    for (const operation of WITH_BODY) {
        const variants = variantsOf(operation);
        for (const variant of variants) {
            const body = { ...skeletonOf(variant, variants.length > 1), zzExtra: 1 };
            expectRejected(await call(operation, { body }), "zzExtra", `${label(operation)} ${JSON.stringify(body)}`);
        }
    }
});

void test("una clave desconocida anidada se rechaza con su ruta", async () => {
    for (const path of ["/gastos/repartir"]) {
        const split = OPENAPI_OPERATIONS.find((operation) => operation.path === path);
        assert.ok(split);
        const body = sample(variantsOf(split)[0]) as { participants: Json[] };
        body.participants[0].zzExtra = 1;
        expectRejected(await call(split, { body }), "participants.0.zzExtra", `${path} anidado`);
    }
});

void test("una propiedad de asignación masiva no declarada da 400 en cada operación con cuerpo", async () => {
    for (const operation of WITH_BODY) {
        const variants = variantsOf(operation);
        for (const variant of variants) {
            for (const key of MASS_KEYS.filter((name) => !(name in propsOf(variant)))) {
                const body = { ...skeletonOf(variant, variants.length > 1), [key]: "zz-mass" };
                expectRejected(await call(operation, { body }), key, `${label(operation)} ${key}`);
            }
        }
    }
});

void test("un valor de tipo incompatible en cualquier propiedad da 400 con el nombre del campo", async () => {
    let checked = 0;
    for (const operation of WITH_BODY) {
        const variants = variantsOf(operation);
        for (const variant of variants) {
            for (const [name, schema] of Object.entries(propsOf(variant))) {
                const wrong = deref(schema).type === "string" ? 12345 : "zz-no-valido";
                const body = { ...skeletonOf(variant, variants.length > 1), [name]: wrong };
                expectRejected(await call(operation, { body }), name, `${label(operation)} ${name}`);
                checked += 1;
            }
        }
    }
    assert.ok(checked > 100);
});

void test("las operaciones con cuerpo vacío válido y las de edición parcial coinciden con el contrato del documento", () => {
    const withoutRequired = WITH_BODY.filter((operation) => {
        const variants = variantsOf(operation);
        return variants.length === 1 && requiredOf(variants[0]).length === 0;
    }).map(label);
    const unions = WITH_BODY.filter((operation) => variantsOf(operation).length > 1).map(label);
    const partial = AT_LEAST_ONE.filter((entry) => !unions.includes(entry));
    assert.deepEqual([...withoutRequired].sort(), [...EMPTY_BODY_OK, ...partial].sort());
    for (const entry of AT_LEAST_ONE) {
        assert.ok(
            WITH_BODY.some((operation) => label(operation) === entry),
            entry,
        );
    }
});

void test("un cuerpo vacío o ausente da 400 salvo en las operaciones que lo aceptan por diseño", async () => {
    for (const operation of WITH_BODY) {
        const accepts = EMPTY_BODY_OK.includes(label(operation));
        for (const options of [{ body: {} }, {}]) {
            const outcome = await call(operation, options);
            if (label(operation) === "POST /auth/account-deletion") {
                // El esquema admite el cuerpo vacío por las cuentas sin contraseña; a las demás se la pide el caso de uso.
                const expected = "body" in options ? 422 : 400;
                assert.equal(outcome.status, expected, `${label(operation)}: ${outcome.text}`);
            } else if (accepts) {
                // Un id de hogar inexistente es 403 para cualquiera, también para el administrador del sistema.
                const missing =
                    /^\/(liquidaciones|prestamos|inversiones|listas-compras|gastos|deudas-hogar|grupohogares)\/\{/.test(
                        operation.path,
                    )
                        ? 403
                        : 404;
                assert.ok(
                    [200, 202, 204, missing, 429].includes(outcome.status),
                    `${label(operation)}: ${String(outcome.status)}`,
                );
            } else {
                assert.equal(outcome.status, 400, `${label(operation)}: ${outcome.text}`);
                assert.ok(outcome.details.length > 0, label(operation));
            }
        }
    }
});

void test("un campo omitido se informa como requerido y una edición parcial vacía pide al menos un campo", async () => {
    const register = OPENAPI_OPERATIONS.find((operation) => operation.operationId === "registerUser");
    assert.ok(register);
    const required = await call(register, { body: {} });
    assert.deepEqual(
        required.details.map((detail) => [detail.field, detail.message]),
        [
            ["email", "Required."],
            ["password", "Required."],
            ["name", "Required."],
        ],
    );
    const patch = OPENAPI_OPERATIONS.find((operation) => label(operation) === "PATCH /grupohogares/{id}");
    assert.ok(patch);
    const empty = await call(patch, { body: {} });
    assert.ok(empty.details.some((detail) => detail.message === "At least one field is required."));
});

void test("un cuerpo que no es objeto o JSON inválido da 400 sin error del servidor", async () => {
    for (const operation of WITH_BODY) {
        for (const rawBody of ["[]", '"x"', "123", "null", "{"]) {
            const outcome = await call(operation, { rawBody });
            assert.equal(outcome.status, 400, `${label(operation)} ${rawBody}: ${outcome.text}`);
        }
        const nonObject = await call(operation, { rawBody: "null" });
        if (nonObject.details.length > 0) assert.equal(nonObject.details[0].field, "body");
    }
});

void test("la respuesta de rechazo no refleja los valores enviados y recorta nombres y detalles", async () => {
    const register = OPENAPI_OPERATIONS.find((operation) => operation.operationId === "registerUser");
    assert.ok(register);
    const sentinel = "valor-centinela-9f3a";
    const long = "k".repeat(500);
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`extra${String(index)}`, sentinel]));
    const outcome = await call(register, { body: { zzExtra: sentinel, [long]: sentinel, ...many } });
    assert.equal(outcome.status, 400);
    assert.ok(!outcome.text.includes(sentinel));
    assert.ok(!outcome.text.includes(long));
    assert.ok(outcome.details.length <= 20);
    assert.ok(outcome.details.every((detail) => detail.field.length <= 64));
    assert.ok(!/stack|\bat \w+.*\.ts/.test(outcome.text));
});

void test("un parámetro de consulta desconocido da 400 en cada operación salvo la sonda de salud", async () => {
    for (const operation of OPENAPI_OPERATIONS) {
        if (QUERY_EXEMPT.includes(label(operation))) continue;
        const required = ((operation.query?.required as string[] | undefined) ?? []).map(
            (name) => `${name}=${randomUUID()}`,
        );
        const path = `${concrete(operation.path)}?${[...required, "zzExtra=1"].join("&")}`;
        expectRejected(await call(operation, { path }), "zzExtra", label(operation));
    }
});

void test("sin token una operación protegida responde 401 aunque la consulta sea desconocida", async () => {
    for (const operation of PROTECTED) {
        const outcome = await call(operation, { path: `${concrete(operation.path)}?zzExtra=1`, token: null });
        assert.equal(outcome.status, 401, label(operation));
    }
});

void test("una consulta repetida o anidada da 400 con y sin esquema de consulta", async () => {
    const list = OPENAPI_OPERATIONS.find((operation) => operation.operationId === "listUsers");
    const me = OPENAPI_OPERATIONS.find((operation) => operation.operationId === "getCurrentUser");
    assert.ok(list && me);
    for (const [operation, query] of [
        [list, "page=1&page=2"],
        [list, "page[a]=1"],
        [me, "page=1&page=2"],
        [me, "page[a]=1"],
    ] as const) {
        const outcome = await call(operation, { path: `${concrete(operation.path)}?${query}` });
        assert.equal(outcome.status, 400, `${label(operation)} ${query}: ${outcome.text}`);
    }
});

void test("un identificador de ruta mal formado no da 400 ni error del servidor", async () => {
    for (const operation of OPENAPI_OPERATIONS.filter((entry) => entry.pathParams && entry.pathParams.length > 0)) {
        const variants = operation.body ? variantsOf(operation) : [];
        const body = variants.length > 0 ? sample(variants[0]) : undefined;
        const outcome = await call(operation, { path: concrete(operation.path, () => "not-a-uuid"), body });
        assert.ok(
            outcome.status !== 400 && outcome.status < 500,
            `${label(operation)}: ${String(outcome.status)} ${outcome.text}`,
        );
    }
});

void test("registrar con un rol asignado de forma masiva no crea el usuario", async () => {
    const register = OPENAPI_OPERATIONS.find((operation) => operation.operationId === "registerUser");
    assert.ok(register);
    const body = { email: "mass@example.com", password: "abcdefg1", name: "Mass", role: UserRole.SYSTEM_ADMIN };
    expectRejected(await call(register, { body }), "role", "register role");
    assert.equal(await app.repos.userRepository.findByEmail("mass@example.com"), null);
});

void test("editar un usuario con un rol de forma masiva no cambia su rol", async () => {
    const member = await app.addUser(UserRole.MEMBER, "member@example.com");
    const patch = OPENAPI_OPERATIONS.find((operation) => label(operation) === "PATCH /usuarios/{id}");
    assert.ok(patch);
    const outcome = await call(patch, {
        path: `/api/v1/usuarios/${member.id}`,
        body: { name: "Nuevo", role: UserRole.SYSTEM_ADMIN },
        token: await app.tokenOf(member),
    });
    expectRejected(outcome, "role", "patch role");
    const stored = await app.repos.userRepository.findById(member.id);
    assert.ok(stored);
    assert.equal(stored.role, UserRole.MEMBER);
    assert.equal(stored.name, member.name);
});

void test("crear un hogar con un propietario asignado de forma masiva no crea el hogar", async () => {
    const create = OPENAPI_OPERATIONS.find((operation) => label(operation) === "POST /grupohogares");
    assert.ok(create);
    const admin = await app.addUser(UserRole.SYSTEM_ADMIN, "owner@example.com");
    const before = await app.repos.groupRepository.findByUser(admin.id);
    const outcome = await call(create, {
        body: { name: "Hogar", ownerId: randomUUID() },
        token: await app.tokenOf(admin),
    });
    expectRejected(outcome, "ownerId", "grupo ownerId");
    assert.deepEqual(await app.repos.groupRepository.findByUser(admin.id), before);
});

void test("toda ruta /api/v1 sin esquema de consulta lleva la guarda de consulta", () => {
    const documented = new Map(OPENAPI_OPERATIONS.map((operation) => [label(operation), operation]));
    assert.deepEqual(
        OPENAPI_OPERATIONS.filter((operation) => operation.query !== undefined).map(label),
        WITH_QUERY_SCHEMA,
    );
    const unguarded: string[] = [];
    let inspected = 0;
    for (const route of collectRoutes(app.app).filter((entry) => entry.path.startsWith("/api/v1"))) {
        const operationPath = route.path.slice("/api/v1".length).replace(/:(\w+)/g, "{$1}");
        for (const method of ["get", "post", "put", "patch", "delete"]) {
            const handlers = route.handlers.filter((entry) => entry.method === method).map((entry) => entry.handler);
            if (handlers.length === 0) continue;
            const key = `${method.toUpperCase()} ${operationPath}`;
            const operation = documented.get(key);
            assert.ok(operation, `${key}: ruta sin operación documentada`);
            inspected += 1;
            if (QUERY_EXEMPT.includes(key) || WITH_QUERY_SCHEMA.includes(key)) continue;
            if (!handlers.includes(rejectUnknownQuery)) unguarded.push(key);
        }
    }
    assert.deepEqual(unguarded, []);
    assert.equal(inspected, OPENAPI_OPERATIONS.filter((operation) => !operation.metricsToken).length);
});
