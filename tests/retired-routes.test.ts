import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { REALTIME_PATH } from "../src/presentation/realtime/realtime-server.js";
import { REFRESH_COOKIE_PATH } from "../src/presentation/refresh-cookie.js";
import { collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

const ID = "11111111-1111-4111-8111-111111111111";
const NOT_FOUND = { error: { code: "not_found", message: "The requested resource was not found." } };

const SETTLEMENT_SUFFIXES = [
    "calculada_pendiente",
    "notificada",
    "pagada_en_revision",
    "verificada_liquidada",
    "anulada",
    "estado",
];

const crud = (collection: string, itemMethods: string[]): [string, string][] => [
    ["GET", collection],
    ["POST", collection],
    ...itemMethods.map((method): [string, string] => [method, `${collection}/${ID}`]),
];

const RETIRED: [string, string][] = [
    ...crud("/accounts", ["GET", "PUT", "DELETE"]),
    ...crud(`/accounts/${ID}/movements`, ["GET", "PUT", "DELETE"]),
    ...crud("/categories", ["GET", "PATCH", "DELETE"]),
    ...crud("/expenses", ["GET", "PATCH", "DELETE"]),
    ["POST", "/expenses/split"],
    ...crud("/budgets", []),
    ["GET", "/reports/export-csv"],
    ["GET", "/audit-logs"],
    ["POST", `/installment-purchases/${ID}/cancel`],
    ["POST", `/compras-plazos/${ID}/pagar`],
    ...crud("/liquidacionpagos", ["GET", "PATCH", "DELETE"]),
    ...SETTLEMENT_SUFFIXES.map((suffix): [string, string] => ["PATCH", `/liquidacionpagos/${ID}/${suffix}`]),
    ["GET", `/liquidacionpagos/${ID}/historial`],
];

// `unread-count` cae en `/notificaciones/{id}`, que responde el mismo 404 por no ser un id propio.
const SHADOWED: [string, string][] = [["GET", "/notificaciones/unread-count"]];

const SPANISH_SEGMENTS = [
    "abonos",
    "adelantar",
    "analitica",
    "anulada",
    "anular",
    "aportes",
    "archivar",
    "balance",
    "balances",
    "bitacora",
    "calculada_pendiente",
    "cancelar",
    "categoriagastos",
    "categorias",
    "ciclos",
    "cobros",
    "comentarios",
    "comprar",
    "compras-plazos",
    "confirmaciones",
    "contactos",
    "cortes",
    "aceptar",
    "consultar",
    "invitaciones",
    "csv",
    "cuentas",
    "deudas",
    "deudas-hogar",
    "deudas-personales",
    "disputar",
    "distribucion-gastos",
    "estado",
    "eventos",
    "excel",
    "exportar",
    "fecha-asiento",
    "gasto-vs-presupuesto",
    "gastos",
    "grupohogares",
    "grupos",
    "historial",
    "inversiones",
    "leida",
    "leidas",
    "libreta",
    "limites",
    "liquidaciones",
    "liquidar",
    "listas-compras",
    "mensual",
    "metricas",
    "mi-parte",
    "miembros",
    "monedas",
    "movimientos",
    "no-leidas",
    "notificaciones",
    "notificada",
    "ocurrencias",
    "pagada_en_revision",
    "pagos",
    "pagos-recurrentes",
    "participaciongastos",
    "pdf",
    "personal",
    "por-cobrar",
    "prestamos",
    "presupuestos",
    "rendimiento",
    "rendimientos",
    "repartir",
    "reportes",
    "resolver-disputa",
    "restaurar",
    "resumen",
    "retirar-disputa",
    "rol",
    "saldar",
    "simular",
    "tablero",
    "usuarios",
    "verificada_liquidada",
    "detalle",
    "preferencias",
    "zonas-horarias",
    "soporte",
    "solicitudes",
    "enlace-contrasena",
    "cambio-correo",
    "vencimiento",
    "novedades",
    "pendientes",
    "vista",
    "gestion",
];

const TECHNICAL_EXCEPTIONS = [
    "api",
    "v1",
    "auth",
    "account-deletion",
    "change-code",
    "email-change",
    "cancel",
    "email-verification",
    "confirm",
    "login",
    "logout",
    "me",
    "password",
    "password-recovery",
    "refresh-token",
    "revoke",
    "register",
    "health",
    "docs",
    "docs-json",
    "assets",
    "locales",
    "ws",
    "items",
    "providers",
    "google",
    "start",
    "callback",
    "methods",
    "link",
    "unlink",
];

const unknownSegments = (paths: string[]): string[] => {
    const allowed = new Set([...SPANISH_SEGMENTS, ...TECHNICAL_EXCEPTIONS]);
    return paths.flatMap((path) =>
        path
            .split("/")
            .filter((segment) => segment !== "" && !segment.startsWith(":") && !allowed.has(segment))
            .map((segment) => `${segment} en ${path}`),
    );
};

let app: RbacApp;
let token: string;

before(async () => {
    app = await startRbacApp();
    token = await app.tokenOf(await app.addUser(UserRole.SYSTEM_ADMIN, "retiradas@example.test"));
});

after(async () => {
    await app.close();
});

const bodyFor = (method: string): unknown => (method === "GET" || method === "DELETE" ? undefined : {});

void test("cada ruta y método retirado responde 404 not_found con token y 401 sin él", async () => {
    for (const [method, path] of [...RETIRED, ...SHADOWED]) {
        const url = `/api/v1${path}`;
        const known = await app.send(method, url, { token, body: bodyFor(method) });
        assert.equal(known.status, 404, `${method} ${path}`);
        assert.deepEqual(await known.json(), NOT_FOUND, `${method} ${path}`);
        const anonymous = await app.send(method, url, { body: bodyFor(method) });
        assert.equal(anonymous.status, 401, `${method} ${path}`);
        await anonymous.arrayBuffer();
    }
});

void test("ninguna ruta montada usa un segmento retirado ni uno en inglés fuera de las excepciones técnicas", () => {
    const paths = collectRoutes(app.app).map((route) => route.path);
    assert.deepEqual(unknownSegments(paths), []);
    assert.deepEqual(
        paths.filter((path) => !path.startsWith("/api/v1/") && !path.startsWith("/api/docs")),
        [],
    );
    assert.deepEqual(
        paths.filter((path) => path.endsWith("/pagar") || path.startsWith("/api/v1/liquidacionpagos")),
        [],
    );
    assert.deepEqual(unknownSegments(["/api/v1/accounts/:id"]), ["accounts en /api/v1/accounts/:id"]);
});

void test("OpenAPI no publica alias, obsoletas ni rutas retiradas", () => {
    const doc = buildOpenApiDocument() as unknown as {
        paths: Record<string, Record<string, { operationId: string; deprecated?: boolean; summary: string }>>;
    };
    const operations = Object.values(doc.paths).flatMap((item) => Object.values(item));
    assert.deepEqual(
        operations.filter((op) => op.deprecated === true),
        [],
    );
    assert.deepEqual(
        operations.filter((op) => /alias/i.test(`${op.operationId} ${op.summary}`)),
        [],
    );
    const paths = Object.keys(doc.paths).map((path) => `/api/v1${path.replace(/\{(\w+)\}/g, ":$1")}`);
    assert.deepEqual(unknownSegments(paths), []);
});

void test("las estáticas ganan a las paramétricas en /cuentas y /notificaciones", async () => {
    const cutoffs = await app.send("GET", "/api/v1/cuentas/cortes", { token });
    assert.equal(cutoffs.status, 200);
    assert.ok(Array.isArray(await cutoffs.json()));
    for (const method of ["PUT", "DELETE"]) {
        const reply = await app.send(method, "/api/v1/cuentas/cortes", { token, body: bodyFor(method) });
        assert.equal(reply.status, 405, method);
        assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
        await reply.arrayBuffer();
    }
    const unread = await app.send("GET", "/api/v1/notificaciones/no-leidas", { token });
    assert.equal(unread.status, 200);
    assert.deepEqual(await unread.json(), { unreadCount: 0 });
    const audit = await app.send("GET", "/api/v1/bitacora", { token });
    assert.equal(audit.status, 200);
    await audit.arrayBuffer();
    const missing = await app.send("GET", `/api/v1/cuentas/${randomUUID()}/movimientos`, { token });
    assert.equal(missing.status, 404);
    await missing.arrayBuffer();
});

void test("las rutas técnicas conservan su path: auth, cookie de refresco, health y ws", async () => {
    assert.equal(REFRESH_COOKIE_PATH, "/api/v1/auth");
    assert.equal(REALTIME_PATH, "/api/v1/ws");
    const health = await app.send("GET", "/api/v1/health");
    assert.equal(health.status, 200);
    await health.arrayBuffer();
    const login = await app.send("POST", "/api/v1/auth/login", { body: {} });
    assert.equal(login.status, 400);
    await login.arrayBuffer();
});
