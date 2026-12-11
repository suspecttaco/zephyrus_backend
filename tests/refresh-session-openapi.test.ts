import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

const doc: unknown = buildOpenApiDocument();

function pick(...path: string[]): unknown {
    let node: unknown = doc;
    for (const key of path) {
        if (typeof node !== "object" || node === null) return undefined;
        node = (node as Record<string, unknown>)[key];
    }
    return node;
}

const keysOf = (...path: string[]): string[] => Object.keys(pick(...path) ?? {}).sort();
const text = (...path: string[]): string => String(pick(...path));
const REFRESH = ["paths", "/auth/refresh-token", "post"];
const REVOKE = ["paths", "/auth/refresh-token/revoke", "post"];
const LOGOUT = ["paths", "/auth/logout", "post"];
const bodyOf = (...operation: string[]): string[] => [
    ...operation,
    "requestBody",
    "content",
    "application/json",
    "schema",
];

void test("R17: las dos rutas nuevas son publicas y declaran sus codigos", () => {
    assert.deepEqual(pick(...REFRESH, "security"), []);
    assert.deepEqual(pick(...REVOKE, "security"), []);
    assert.deepEqual(keysOf(...REFRESH, "responses"), [
        "200",
        "400",
        "401",
        "405",
        "409",
        "413",
        "415",
        "429",
        "default",
    ]);
    assert.deepEqual(keysOf(...REVOKE, "responses"), ["204", "400", "405", "413", "415", "default"]);
    assert.equal(pick(...REFRESH, "operationId"), "refreshSession");
    assert.equal(pick(...REVOKE, "operationId"), "revokeRefreshSession");
});

void test("R17: el 200 y los 204 documentan Set-Cookie y no-store, y el 429 documenta Retry-After", () => {
    assert.match(
        text(...REFRESH, "responses", "200", "headers", "Set-Cookie", "description"),
        /HttpOnly; SameSite=Strict; Path=\/api\/v1\/auth/,
    );
    assert.deepEqual(pick(...REFRESH, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    assert.deepEqual(pick(...REVOKE, "responses", "204", "headers", "Set-Cookie", "schema"), { type: "string" });
    assert.deepEqual(pick(...LOGOUT, "responses", "204", "headers", "Set-Cookie", "schema"), { type: "string" });
    assert.ok(pick("components", "responses", "TooManyRequests", "headers", "Retry-After"));
    assert.match(text("components", "responses", "TooManyRequests", "description"), /renovación/);
    assert.ok(pick("paths", "/auth/register", "post", "responses", "201", "headers", "Set-Cookie"));
    assert.ok(pick("paths", "/auth/login", "post", "responses", "200", "headers", "Set-Cookie"));
});

void test("R17: AuthSession suma refreshToken y refreshExpiresIn como opcionales sin tocar los requeridos", () => {
    const session = ["components", "schemas", "AuthSession"];
    assert.deepEqual(pick(...session, "required"), ["user", "accessToken", "tokenType", "expiresIn"]);
    assert.equal(pick(...session, "properties", "refreshToken", "pattern"), "^[A-Za-z0-9_-]{43}$");
    assert.equal(pick(...session, "properties", "refreshExpiresIn", "type"), "integer");
    assert.equal(
        pick(...REFRESH, "responses", "200", "content", "application/json", "schema", "$ref"),
        "#/components/schemas/AuthSession",
    );
});

void test("R17: los cuerpos de registro, login, renovacion, revocacion y logout declaran los campos nuevos y cierran propiedades", () => {
    for (const path of ["/auth/register", "/auth/login"]) {
        const schema = bodyOf("paths", path, "post");
        assert.deepEqual(pick(...schema, "properties", "refreshTransport", "enum"), ["body", "cookie"], path);
        assert.equal(pick(...schema, "additionalProperties"), false, path);
    }
    for (const operation of [REFRESH, REVOKE, LOGOUT]) {
        const schema = bodyOf(...operation);
        assert.deepEqual(keysOf(...schema, "properties"), ["refreshToken"]);
        assert.equal(pick(...schema, "required"), undefined);
        assert.equal(pick(...schema, "additionalProperties"), false);
    }
    assert.equal(pick(...bodyOf("paths", "/usuarios", "post"), "properties", "refreshTransport"), undefined);
});

void test("R17: la cookie se declara como esquema informativo y la nota de sesion cubre rotacion, reuso y gracia", () => {
    assert.equal(pick("components", "securitySchemes", "cookieAuth", "type"), "apiKey");
    assert.equal(pick("components", "securitySchemes", "cookieAuth", "name"), "zx_refresh");
    assert.match(text("info", "description"), /Sesión renovable/);
    for (const term of ["un solo uso", "revoca toda la familia", "409"]) {
        assert.ok(text("info", "description").includes(term), term);
    }
    for (const term of ["10 s", "7 días", "30 días", "una sola vez"]) {
        assert.ok(text(...REFRESH, "description").includes(term), term);
    }
    assert.match(text(...LOGOUT, "description"), /nunca otras sesiones del usuario/);
});

void test("R17: la renovacion, la revocacion y el logout documentan el 415 por Content-Type con la cookie", () => {
    assert.match(text(...REFRESH, "description"), /415 sin rotar nada/);
    assert.match(text(...REVOKE, "description"), /415 sin revocar nada/);
    assert.match(text(...LOGOUT, "description"), /Content-Type debe ser application\/json \(415 si no\)/);
    for (const operation of [REFRESH, REVOKE, LOGOUT]) assert.ok(pick(...operation, "responses", "415"));
});
