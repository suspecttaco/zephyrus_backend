/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- el documento OpenAPI es JSON dinámico */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import express from "express";
import { Validator } from "@seriousme/openapi-schema-validator";
import { UserRole } from "../src/domain/enums.js";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, MAX_PAGE } from "../src/presentation/schemas/query-schemas.js";
import { PUBLIC_V1_PATHS, collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

type Json = Record<string, any>;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

function operationKeys(paths: Json): string[] {
    const keys: string[] = [];
    for (const [path, item] of Object.entries(paths)) {
        for (const method of METHODS) {
            if (method in (item as Json)) keys.push(`${method.toUpperCase()} /api/v1${path}`);
        }
    }
    return keys.sort();
}

function routeKeys(app: express.Express): string[] {
    const keys: string[] = [];
    for (const route of collectRoutes(app)) {
        if (!route.path.startsWith("/api/v1")) continue;
        const path = route.path.replace(/:(\w+)/g, "{$1}");
        for (const method of METHODS) {
            if (route.handlers.some((entry) => entry.method === method)) keys.push(`${method.toUpperCase()} ${path}`);
        }
    }
    return keys.sort();
}

function collectRefs(node: unknown, refs: string[] = []): string[] {
    if (Array.isArray(node)) node.forEach((item) => collectRefs(item, refs));
    else if (node && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
            if (key === "$ref" && typeof value === "string") refs.push(value);
            else collectRefs(value, refs);
        }
    }
    return refs;
}

function resolveRef(doc: Json, ref: string): unknown {
    return ref
        .replace(/^#\//, "")
        .split("/")
        .reduce<unknown>((node, part) => (node as Json | undefined)?.[part], doc);
}

function sortedKeys(value: unknown): string[] {
    return Object.keys(value as object).sort();
}

let app: RbacApp;
let doc: Json;
before(async () => {
    app = await startRbacApp();
    doc = (await (await app.send("GET", "/api/docs-json")).json()) as Json;
});
after(async () => {
    await app.close();
});

void test("is served as JSON with the package version and a relative server", async () => {
    const res = await app.send("GET", "/api/docs-json");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
        version: string;
    };
    assert.match(doc.openapi, /^3\.0\./);
    assert.equal(doc.info.version, pkg.version);
    assert.deepEqual(doc.servers, [{ url: "/api/v1" }]);
    assert.match(doc.info.description, /heredadas bajo \/api\/\* \(sin \/v1\) no están documentadas/);
    assert.match(doc.info.description, /Authorize/);
    assert.match(doc.info.description, /accessToken/);
});

void test("validates against the official OpenAPI 3.0 schema and resolves every reference", async () => {
    const result = await new Validator().validate(doc);
    assert.equal(result.valid, true, JSON.stringify(result));
    const refs = collectRefs(doc);
    assert.ok(refs.length > 0);
    for (const ref of refs) assert.notEqual(resolveRef(doc, ref), undefined, `unresolved ${ref}`);
});

void test("rejects a document that is not valid OpenAPI 3.0", async () => {
    const broken = structuredClone(doc);
    delete broken.info;
    assert.equal((await new Validator().validate(broken)).valid, false);
    const orphan = structuredClone(doc);
    orphan.paths["/health"].get.responses.default = { $ref: "#/components/responses/Missing" };
    assert.equal(resolveRef(orphan, "#/components/responses/Missing"), undefined);
});

// Documentada pero montada solo cuando la API arranca con METRICS_TOKEN; la app de estas pruebas no la trae.
const METRICS_KEY = "GET /api/v1/metricas/rendimiento";
// Tambien condicional (WS_ENABLED): la app de estas pruebas no monta el canal y la operacion vive fuera de OPENAPI_OPERATIONS.
const REALTIME_KEY = "GET /api/v1/ws";

void test("documents exactly the operations the router exposes", () => {
    assert.deepEqual(
        operationKeys(doc.paths).filter((key) => key !== METRICS_KEY && key !== REALTIME_KEY),
        routeKeys(app.app),
    );
    assert.ok(operationKeys(doc.paths).includes(METRICS_KEY));
    assert.ok(operationKeys(doc.paths).includes(REALTIME_KEY));
    assert.equal(operationKeys(doc.paths).length, OPENAPI_OPERATIONS.length + 1);
    const ids = Object.values(doc.paths).flatMap((item) => Object.values(item as Json).map((op) => op.operationId));
    assert.equal(new Set(ids).size, ids.length);
});

void test("detects a documented operation that has no route and a route that is not documented", () => {
    const mutated = structuredClone(doc);
    delete mutated.paths["/usuarios/{id}/rol"].patch;
    assert.notDeepEqual(operationKeys(mutated.paths), routeKeys(app.app));
    const probe = express();
    probe.get("/api/v1/nueva", (_req, res) => res.end());
    probe.get("/api/v1/health", (_req, res) => res.end());
    assert.notDeepEqual(operationKeys(doc.paths), routeKeys(probe));
    const extra = routeKeys(probe).filter((key) => !operationKeys(doc.paths).includes(key));
    assert.deepEqual(extra, ["GET /api/v1/nueva"]);
});

void test("documents GET /items as a public operation with 200, 400 and 405", () => {
    const operation = doc.paths["/items"].get;
    assert.deepEqual(operation.security, []);
    assert.deepEqual(Object.keys(operation.responses).sort(), ["200", "400", "405", "default"]);
    assert.deepEqual(Object.keys(doc.paths["/items"]), ["get"]);
});

void test("declares bearer security only on the protected operations", () => {
    assert.deepEqual(doc.components.securitySchemes.bearerAuth, {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
    });
    const secured: string[] = [];
    for (const [path, item] of Object.entries(doc.paths)) {
        for (const method of METHODS) {
            const op = (item as Json)[method] as Json | undefined;
            if (!op) continue;
            assert.ok(Array.isArray(op.security));
            if (op.security.length > 0) {
                if (op.operationId === "getPerformanceMetrics") {
                    assert.deepEqual(op.security, [{ metricsToken: [] }]);
                    continue;
                }
                assert.deepEqual(op.security, [{ bearerAuth: [] }]);
                if (op.operationId !== "connectRealtime") secured.push(`/api/v1${path}`);
            }
        }
    }
    const expected = routeKeys(app.app)
        .map((key) => key.split(" ")[1])
        .filter((path) => !(PUBLIC_V1_PATHS as readonly string[]).includes(path.replace(/\{id\}/, ":id")));
    assert.deepEqual([...new Set(secured)].sort(), [...new Set(expected)].sort());
});

void test("derives request schemas from the validation rules", () => {
    const { paths, components } = doc;
    const register = paths["/auth/register"].post.requestBody.content["application/json"].schema as Json;
    const login = paths["/auth/login"].post.requestBody.content["application/json"].schema as Json;
    const role = paths["/usuarios/{id}/rol"].patch.requestBody.content["application/json"].schema as Json;
    for (const schema of [register, login, role]) assert.equal(schema.additionalProperties, false);
    assert.equal(register.properties.email.format, "email");
    assert.equal(register.properties.password.minLength, 8);
    assert.equal(register.properties.password.maxLength, 72);
    assert.match(register.properties.password.description, /bytes/);
    assert.deepEqual(role.properties.role.enum, Object.values(UserRole));
    assert.deepEqual(components.schemas.User.properties.role.enum, Object.values(UserRole));
    assert.deepEqual(components.schemas.Error.properties.error.properties.code.enum, Object.keys(ERROR_MESSAGES));

    const params = Object.fromEntries(
        (paths["/usuarios"].get.parameters as Json[]).map((param) => [param.name, param.schema as Json]),
    );
    assert.deepEqual(params.page, { type: "integer", minimum: 1, maximum: MAX_PAGE, default: DEFAULT_PAGE });
    assert.deepEqual(params.limit, { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT });
    assert.deepEqual(params.sortBy.enum, ["createdAt", "email", "name"]);
    assert.deepEqual(params.order.enum, ["ASC", "DESC", "asc", "desc"]);
});

void test("matches real response bodies and documents every observed status", async () => {
    const admin = await app.addUser(UserRole.HOUSEHOLD_ADMIN, "admin@example.com");
    const reader = await app.addUser(UserRole.READER, "reader@example.com");
    const adminToken = await app.tokenOf(admin);
    const readerToken = await app.tokenOf(reader);
    const required = (name: string): string[] => [...(doc.components.schemas[name].required as string[])].sort();
    const withRefresh = (name: string): string[] => [...required(name), "refreshExpiresIn", "refreshToken"].sort();
    const documented = (method: string, path: string): string[] => Object.keys(doc.paths[path][method].responses);
    const observe = (method: string, path: string, status: number, docPath: string): void => {
        assert.ok(documented(method, docPath).includes(String(status)), `${method} ${docPath} ${String(status)}`);
    };

    const registered = await app.send("POST", "/api/v1/auth/register", {
        body: { email: "nuevo@example.com", password: "ejemplo-1234", name: "Nuevo" },
    });
    assert.equal(registered.status, 201);
    const session = (await registered.json()) as Json;
    assert.deepEqual(sortedKeys(session), withRefresh("AuthSession"));
    assert.deepEqual(sortedKeys(session.user), required("User"));
    observe("post", "/api/v1/auth/register", 201, "/auth/register");

    const login = await app.send("POST", "/api/v1/auth/login", {
        body: { email: "nuevo@example.com", password: "ejemplo-1234" },
    });
    assert.equal(login.status, 200);
    assert.deepEqual(sortedKeys(await login.json()), withRefresh("AuthSession"));

    const list = await app.send("GET", "/api/v1/usuarios", { token: adminToken });
    assert.equal(list.status, 200);
    assert.deepEqual(sortedKeys(await list.json()), required("UserPage"));

    const me = await app.send("GET", "/api/v1/auth/me", { token: adminToken });
    assert.deepEqual(sortedKeys(await me.json()), required("User"));
    const one = await app.send("GET", `/api/v1/usuarios/${admin.id}`, { token: adminToken });
    assert.deepEqual(sortedKeys(await one.json()), required("User"));
    const health = await app.send("GET", "/api/v1/health");
    assert.deepEqual(sortedKeys(await health.json()), required("Health"));

    const cases: [string, string, string, number, Parameters<RbacApp["send"]>[2]][] = [
        ["get", "/api/v1/usuarios", "/usuarios", 401, {}],
        ["get", "/api/v1/usuarios", "/usuarios", 403, { token: readerToken }],
        ["get", "/api/v1/usuarios", "/usuarios", 400, { token: adminToken }],
        ["get", `/api/v1/usuarios/${crypto.randomUUID()}`, "/usuarios/{id}", 404, { token: adminToken }],
        ["post", "/api/v1/auth/register", "/auth/register", 400, { body: {} }],
        [
            "post",
            "/api/v1/auth/register",
            "/auth/register",
            409,
            {
                body: { email: "nuevo@example.com", password: "ejemplo-1234", name: "Nuevo" },
            },
        ],
        [
            "post",
            "/api/v1/auth/login",
            "/auth/login",
            401,
            { body: { email: "x@example.com", password: "ejemplo-1234" } },
        ],
        ["get", "/api/v1/health", "/health", 405, {}],
        ["post", "/api/v1/auth/login", "/auth/login", 405, {}],
    ];
    assert.ok(documented("post", "/auth/login").includes("429"));
    assert.deepEqual(doc.components.responses.TooManyRequests.headers["Retry-After"].schema, {
        type: "integer",
        minimum: 1,
    });
    for (const [method, path, docPath, status, options] of cases) {
        const path2 = status === 400 && path === "/api/v1/usuarios" ? `${path}?page=0` : path;
        const res = await app.send(status === 405 ? "PUT" : method.toUpperCase(), path2, options);
        assert.equal(res.status, status, `${method} ${path2}`);
        observe(method, path, status, docPath);
        if (status === 405) assert.ok(res.headers.get("allow"));
    }
    assert.ok(doc.components.responses.MethodNotAllowed.headers.Allow);
});

void test("does not leak configuration or secrets", () => {
    const text = JSON.stringify(doc);
    for (const needle of ["JWT_SECRET", "DATABASE_URL", "REDIS_URL", "postgres://", "redis://", "SEED_"]) {
        assert.equal(text.includes(needle), false, needle);
    }
    for (const value of [process.env.JWT_SECRET, process.env.SEED_PASSWORD]) {
        if (value) assert.equal(text.includes(value), false);
    }
    assert.deepEqual(buildOpenApiDocument(), doc);
});

void test("serves the interface without external origins or inline code", async () => {
    const res = await app.send("GET", "/api/docs");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
    const csp = res.headers.get("content-security-policy") ?? "";
    const scriptSrc = /script-src ([^;]*)/.exec(csp)?.[1] ?? "";
    assert.match(scriptSrc, /'self'/);
    assert.doesNotMatch(scriptSrc, /unsafe-inline/);
    const html = await res.text();
    assert.doesNotMatch(html, /https?:\/\//);
    assert.doesNotMatch(html, /<style|<script>|style=|onclick=/);
    const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    assert.ok(urls.length >= 3);
    for (const url of urls) assert.match(url, /^\/api\/docs\/assets\//);
});

void test("serves only the listed assets with their types and cache policy", async () => {
    for (const [file, type] of [
        ["swagger-ui.css", /^text\/css/],
        ["swagger-ui-bundle.js", /^text\/javascript/],
        ["init.js", /^text\/javascript/],
    ] as const) {
        const res = await app.send("GET", `/api/docs/assets/${file}`);
        assert.equal(res.status, 200, file);
        assert.match(res.headers.get("content-type") ?? "", type);
        assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
        assert.ok((await res.text()).length > 0);
    }
    const init = await (await app.send("GET", "/api/docs/assets/init.js")).text();
    assert.match(init, /\/api\/docs-json/);
    for (const file of ["package.json", "..%2f..%2fpackage.json", "swagger-ui-bundle.js.map", "index.html"]) {
        const res = await app.send("GET", `/api/docs/assets/${file}`);
        assert.equal(res.status, 404, file);
        assert.equal(((await res.json()) as Json).error.code, "not_found");
    }
});

void test("answers 405 with Allow on the documentation routes", async () => {
    for (const path of ["/api/docs", "/api/docs-json", "/api/docs/assets/init.js"]) {
        for (const method of ["POST", "DELETE"]) {
            const res = await app.send(method, path);
            assert.equal(res.status, 405, `${method} ${path}`);
            assert.equal(res.headers.get("allow"), "GET, HEAD");
            assert.equal(((await res.json()) as Json).error.code, "method_not_allowed");
        }
    }
});

void test("keeps denying unknown /api/v1 paths without a token", async () => {
    for (const path of ["/api/v1/docs", "/api/v1/docs-json", "/api/v1/nada"]) {
        assert.equal((await app.send("GET", path)).status, 401, path);
    }
});

void test("la descripción documenta el límite de cuerpo, las cabeceras y el freno de login, y toda operación con cuerpo declara 413", () => {
    const doc = buildOpenApiDocument() as Json;
    const description = doc.info.description as string;
    assert.match(description, /100 KiB \(102 400 bytes/);
    assert.match(description, /HTTP_BODY_LIMIT_BYTES/);
    assert.match(description, /413 payload_too_large/);
    assert.match(description, /X-Frame-Options: DENY/);
    assert.match(description, /X-Content-Type-Options: nosniff/);
    assert.match(description, /5 intentos fallidos desde el mismo correo e IP/);
    assert.match(description, /Retry-After/);
    assert.match(description, /900 s/);

    const withBody: string[] = [];
    for (const [path, item] of Object.entries(doc.paths as Json)) {
        for (const method of METHODS) {
            const operation = (item as Json)[method] as Json | undefined;
            if (operation?.requestBody) {
                withBody.push(`${method} ${path}`);
                assert.ok("413" in operation.responses, `${method} ${path} declara 413`);
            }
        }
    }
    assert.ok(withBody.length > 10);
    assert.deepEqual(doc.paths["/auth/login"].post.responses["429"], {
        $ref: "#/components/responses/TooManyRequests",
    });
});

void test("el alta de miembros publica las variantes userId y email y describe el 422 y el 429", () => {
    const { paths } = buildOpenApiDocument() as unknown as {
        paths: Record<
            string,
            {
                post: {
                    description: string;
                    requestBody: {
                        content: {
                            "application/json": {
                                schema: { oneOf: { required: string[]; properties: Record<string, unknown> }[] };
                            };
                        };
                    };
                };
            }
        >;
    };
    const { post } = paths["/grupohogares/{id}/miembros"];
    const variants = post.requestBody.content["application/json"].schema.oneOf;
    assert.deepEqual(
        variants.map((variant) => [variant.required, Object.keys(variant.properties)]),
        [
            [["userId"], ["userId", "role"]],
            [["email"], ["email", "role"]],
        ],
    );
    assert.match(post.description, /`email`.*422 `member_not_addable`.*429 `too_many_requests`/s);
});
