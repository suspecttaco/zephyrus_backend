import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import express from "express";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { startTestApp } from "./helpers.js";
import { PUBLIC_V1_PATHS, collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const DOCS_ROUTES = ["/api/docs", "/api/docs-json", "/api/docs/assets/:file"];

const LEGACY_UNDOCUMENTED = ["GET /api/health", "GET /api/movements/export"].sort();

interface Classified {
    v1: string[];
    docs: string[];
    legacy: string[];
}

function methodKeys(routes: ReturnType<typeof collectRoutes>, from: string): string[] {
    return routes
        .filter((route) => route.path.startsWith(from))
        .flatMap((route) =>
            METHODS.filter((method) => route.handlers.some((entry) => entry.method === method)).map(
                (method) => `${method.toUpperCase()} ${route.path}`,
            ),
        );
}

function classify(app: express.Express): Classified {
    const routes = collectRoutes(app);
    const docs = routes.filter((route) => DOCS_ROUTES.includes(route.path));
    const rest = routes.filter((route) => !DOCS_ROUTES.includes(route.path));
    return {
        v1: methodKeys(rest, "/api/v1")
            .map((key) => key.replace(/:(\w+)/g, "{$1}"))
            .sort(),
        docs: docs.map((route) => route.path).sort(),
        legacy: methodKeys(
            rest.filter((route) => !route.path.startsWith("/api/v1")),
            "/api",
        ).sort(),
    };
}

// Documentada pero solo montada cuando la API arranca con METRICS_TOKEN: la app de la auditoria no la trae.
const CONDITIONAL_ROUTES = ["GET /api/v1/metricas/rendimiento"];

// Documentada pero solo montada con el canal WebSocket habilitado; vive fuera de OPENAPI_OPERATIONS.
const REALTIME_ROUTES = ["GET /api/v1/ws"];

function documentedKeys(paths: Record<string, Record<string, unknown>>): string[] {
    return Object.entries(paths)
        .flatMap(([path, item]) =>
            METHODS.filter((method) => method in item).map((method) => `${method.toUpperCase()} /api/v1${path}`),
        )
        .filter((key) => !CONDITIONAL_ROUTES.includes(key) && !REALTIME_ROUTES.includes(key))
        .sort();
}

function diff(routes: string[], documented: string[]): string[] {
    return [
        ...routes.filter((key) => !documented.includes(key)).map((key) => `ruta sin documentar: ${key}`),
        ...documented.filter((key) => !routes.includes(key)).map((key) => `operación sin ruta: ${key}`),
    ];
}

function unclassified(found: Classified): string[] {
    return found.legacy.filter((key) => !LEGACY_UNDOCUMENTED.includes(key));
}

let app: RbacApp;
const doc = buildOpenApiDocument();
before(async () => {
    app = await startRbacApp();
});
after(async () => {
    await app.close();
});

void test("R1: every /api/v1 method and path has exactly one operation and vice versa", () => {
    const found = classify(app.app);
    const documented = documentedKeys(doc.paths);
    assert.deepEqual(diff(found.v1, documented), []);
    assert.equal(found.v1.length + CONDITIONAL_ROUTES.length, OPENAPI_OPERATIONS.length);
    assert.equal(documented.length + CONDITIONAL_ROUTES.length, OPENAPI_OPERATIONS.length);
    assert.equal(new Set(found.v1).size, found.v1.length);
});

void test("R1: con METRICS_TOKEN la ruta condicional existe y esta documentada", async () => {
    const withMetrics = await startRbacApp({
        metrics: { token: "metrics-token-0123456789", read: () => ({ cache: {} as never, pool: null }) },
    });
    try {
        const found = classify(withMetrics.app);
        assert.deepEqual(
            found.v1.filter((key) => CONDITIONAL_ROUTES.includes(key)),
            CONDITIONAL_ROUTES,
        );
        assert.deepEqual(diff(found.v1, [...documentedKeys(doc.paths), ...CONDITIONAL_ROUTES].sort()), []);
    } finally {
        await withMetrics.close();
    }
});

void test("R1: con el canal WebSocket habilitado la ruta existe y esta documentada", async () => {
    const withRealtime = await startTestApp(undefined, { realtime: {} });
    try {
        const found = classify(withRealtime.app);
        assert.deepEqual(
            found.v1.filter((key) => REALTIME_ROUTES.includes(key)),
            REALTIME_ROUTES,
        );
        const documentedRealtime = Object.entries(doc.paths).flatMap(([path, item]) =>
            METHODS.filter((method) => method in item).map((method) => `${method.toUpperCase()} /api/v1${path}`),
        );
        assert.ok(REALTIME_ROUTES.every((key) => documentedRealtime.includes(key)));
    } finally {
        await withRealtime.close();
    }
});

void test("R1: a route without operation and an operation without route are both reported", () => {
    const probe = express();
    probe.get("/api/v1/nueva", (_req, res) => res.end());
    probe.get("/api/v1/health", (_req, res) => res.end());
    const differences = diff(classify(probe).v1, documentedKeys(doc.paths));
    assert.ok(differences.includes("ruta sin documentar: GET /api/v1/nueva"));
    assert.ok(differences.includes("operación sin ruta: POST /api/v1/auth/login"));
});

void test("R2: every route outside /api/v1 is documentation or a closed legacy list", () => {
    const found = classify(app.app);
    assert.deepEqual(found.docs, [...DOCS_ROUTES].sort());
    assert.deepEqual(found.legacy, LEGACY_UNDOCUMENTED);
    assert.deepEqual(unclassified(found), []);
    const documentedPaths = Object.keys(doc.paths);
    assert.equal(
        documentedPaths.some((path) => path.startsWith("/movements")),
        false,
    );
    assert.match(doc.info.description, /\/api\/\*/);
    assert.match(doc.info.description, /no están documentadas/);
});

void test("R2: a new unclassified legacy route fails the audit and names itself", () => {
    const probe = express();
    probe.get("/api/legacy-nuevo", (_req, res) => res.end());
    assert.deepEqual(unclassified(classify(probe)), ["GET /api/legacy-nuevo"]);
});

void test("R3: operations are public exactly for PUBLIC_V1_PATHS and protected ones document 401", () => {
    const publicPaths = new Set<string>();
    for (const [path, item] of Object.entries(doc.paths)) {
        for (const method of METHODS) {
            const operation = item[method] as
                { security: unknown[]; responses: Record<string, unknown>; operationId: string } | undefined;
            if (!operation) continue;
            if (operation.security.length === 0) {
                assert.deepEqual(operation.security, []);
                publicPaths.add(`/api/v1${path}`);
            } else if (CONDITIONAL_ROUTES.includes(`${method.toUpperCase()} /api/v1${path}`)) {
                assert.deepEqual(operation.security, [{ metricsToken: [] }]);
                assert.ok("401" in operation.responses && "404" in operation.responses);
            } else {
                assert.deepEqual(operation.security, [{ bearerAuth: [] }], `${method} ${path}`);
                assert.ok("401" in operation.responses, `${method} ${path} sin 401`);
            }
        }
    }
    assert.deepEqual([...publicPaths].sort(), [...PUBLIC_V1_PATHS].sort());
    assert.deepEqual(doc.components.securitySchemes.bearerAuth, {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
    });
});

void test("R3: the public paths of the audit match the real public routes", () => {
    const found = classify(app.app);
    for (const path of PUBLIC_V1_PATHS) {
        assert.ok(
            found.v1.some((key) => key.endsWith(` ${path.replace(/:(\w+)/g, "{$1}")}`)),
            path,
        );
    }
});
