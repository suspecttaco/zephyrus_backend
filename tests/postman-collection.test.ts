import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { OPENAPI_OPERATIONS, REALTIME_OPERATION, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import type { PostmanItem } from "../scripts/export-postman.js";
import {
    COLLECTION_FILE,
    ENVIRONMENT_FILE,
    buildPostmanCollection,
    buildPostmanEnvironment,
    serialize,
} from "../scripts/export-postman.js";

type Json = Record<string, unknown>;

const doc = buildOpenApiDocument();
const generated = buildPostmanCollection(doc);

function requests(items: PostmanItem[]): PostmanItem[] {
    return items.flatMap((item) => (item.item ? requests(item.item) : [item]));
}

function requestKey(item: PostmanItem): string {
    const path = item.request.url.path
        .slice(2)
        .join("/")
        .replace(/:(\w+)/g, "{$1}");
    return `${item.request.method} /${path}`;
}

const REUSE_FOLDER = "Ejemplo: reuso de refresh token";

void test("R9: one request per OpenAPI operation, grouped by tag", async () => {
    const collection = await generated;
    const all = requests(collection.item.filter((folder) => folder.name !== REUSE_FOLDER));
    assert.equal(all.length, OPENAPI_OPERATIONS.length);
    const keys = all.map(requestKey);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(keys.sort(), OPENAPI_OPERATIONS.map((op) => `${op.method.toUpperCase()} ${op.path}`).sort());
    assert.deepEqual(
        collection.item.map((folder) => folder.name),
        [...doc.tags.map((tag) => tag.name).filter((name) => name !== REALTIME_OPERATION.tag), REUSE_FOLDER],
    );
    for (const folder of collection.item.filter((entry) => entry.name !== REUSE_FOLDER)) {
        const expected = OPENAPI_OPERATIONS.filter((op) => op.tag === folder.name).length;
        assert.equal(requests([folder]).length, expected, folder.name);
    }
});

void test("R9: every URL uses {{baseUrl}} with no literal host and path params as variables", async () => {
    const all = requests((await generated).item);
    for (const item of all) {
        const { url } = item.request;
        assert.deepEqual(url.host, ["{{baseUrl}}"]);
        assert.match(url.raw, /^\{\{baseUrl\}\}\/api\/v1(\/|$|\?)/);
        assert.doesNotMatch(JSON.stringify(item), /https?:\/\/|localhost|127\.0\.0\.1/);
        const params = url.path.filter((part) => part.startsWith(":")).map((part) => part.slice(1));
        assert.deepEqual(
            url.variable.map((variable) => variable.key),
            params,
        );
    }
});

void test("R9: operations with a JSON request body carry a valid example body", async () => {
    const all = requests((await generated).item);
    const withBody = OPENAPI_OPERATIONS.filter((op) => op.body);
    assert.ok(withBody.length > 10);
    for (const op of withBody) {
        const body = all.find((entry) => requestKey(entry) === `${op.method.toUpperCase()} ${op.path}`)?.request.body;
        assert.ok(body, `${op.method} ${op.path} sin cuerpo`);
        assert.equal(body.mode, "raw");
        assert.doesNotThrow(() => JSON.parse(body.raw));
    }
    const bodyOf = (key: string): string => {
        const raw = all.find((entry) => requestKey(entry) === key)?.request.body?.raw;
        assert.ok(raw, key);
        return raw;
    };
    assert.deepEqual(JSON.parse(bodyOf("POST /auth/login")), {
        email: "ana@example.com",
        password: "ejemplo-1234",
    });
    assert.ok(Array.isArray((JSON.parse(bodyOf("POST /gastos/repartir")) as Json).participants));
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /prestamos")) as Json).sort(), [
        "amountInCents",
        "borrowerId",
        "description",
        "groupId",
        "lenderId",
    ]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /prestamos/{id}/abonos")) as Json), ["amountInCents"]);
    assert.deepEqual(JSON.parse(bodyOf("POST /prestamos/{id}/liquidar")), {});
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /inversiones")) as Json).sort(), ["groupId", "name"]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /inversiones/{id}/aportes")) as Json).sort(), [
        "accountId",
        "amountInCents",
    ]);
    assert.deepEqual(JSON.parse(bodyOf("POST /inversiones/{id}/rendimientos")), { amountInCents: 1500 });
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /compras-plazos")) as Json).sort(), [
        "accountId",
        "description",
        "monthlyPaymentInCents",
        "totalAmountInCents",
        "totalInstallments",
    ]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /compras-plazos/{id}/adelantar")) as Json), ["count"]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /listas-compras")) as Json).sort(), ["groupId", "name"]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /listas-compras/{id}/items")) as Json), ["name"]);
    assert.deepEqual(Object.keys(JSON.parse(bodyOf("POST /listas-compras/{id}/items/{itemId}/comprar")) as Json), [
        "priceInCents",
    ]);
});

void test("R10: bearer auth at collection level, noauth on public operations, token saved on login and register", async () => {
    const collection = await generated;
    assert.deepEqual(collection.auth, {
        type: "bearer",
        bearer: [{ key: "token", value: "{{accessToken}}", type: "string" }],
    });
    const all = requests(collection.item);
    const publicKeys = OPENAPI_OPERATIONS.filter((op) => op.public && !op.metricsToken).map(
        (op) => `${op.method.toUpperCase()} ${op.path}`,
    );
    assert.deepEqual(publicKeys.sort(), [
        "GET /auth/google/callback",
        "GET /auth/google/start",
        "GET /auth/providers",
        "GET /health",
        "GET /items",
        "POST /auth/email-change/cancel",
        "POST /auth/email-change/confirm",
        "POST /auth/email-verification/confirm",
        "POST /auth/login",
        "POST /auth/password-recovery",
        "POST /auth/password-recovery/confirm",
        "POST /auth/refresh-token",
        "POST /auth/refresh-token/revoke",
        "POST /auth/register",
    ]);
    const metricsKey = "GET /metricas/rendimiento";
    for (const item of all) {
        const isPublic = publicKeys.includes(requestKey(item));
        if (requestKey(item) === metricsKey) {
            assert.deepEqual(item.request.auth, {
                type: "bearer",
                bearer: [{ key: "token", value: "{{metricsToken}}", type: "string" }],
            });
            continue;
        }
        assert.deepEqual(item.request.auth, isPublic ? { type: "noauth" } : undefined, requestKey(item));
    }
    for (const key of ["POST /auth/login", "POST /auth/register", "POST /auth/refresh-token"]) {
        const item = all.find((entry) => requestKey(entry) === key);
        const script = item?.event?.find((event) => event.listen === "test");
        assert.match(
            (script?.script.exec ?? []).join("\n"),
            /collectionVariables\.set\("accessToken", session\.accessToken\)/,
        );
        assert.match(
            (script?.script.exec ?? []).join("\n"),
            /collectionVariables\.set\("refreshToken", session\.refreshToken\)/,
        );
    }
    assert.equal(all.filter((item) => item.event).length, 3);
});

void test("R8: generation is deterministic and the document is valid Postman v2.1", async () => {
    const first = serialize(await generated);
    const second = serialize(await buildPostmanCollection(buildOpenApiDocument()));
    assert.equal(first, second);
    const { info } = JSON.parse(first) as { info: { schema: string; _postman_id: string } };
    assert.equal(info.schema, "https://schema.getpostman.com/json/collection/v2.1.0/collection.json");
    assert.match(info._postman_id, /^[0-9a-f-]{36}$/);
});

void test("R10: the environment sets baseUrl and empty accessToken, refreshToken and metricsToken without secrets", () => {
    const environment = buildPostmanEnvironment();
    assert.deepEqual(
        environment.values.map((value) => [value.key, value.value]),
        [
            ["baseUrl", "http://localhost:3000"],
            ["accessToken", ""],
            ["refreshToken", ""],
            ["previousRefreshToken", ""],
            ["metricsToken", ""],
        ],
    );
    assert.doesNotMatch(readFileSync(ENVIRONMENT_FILE, "utf8"), /Bearer|eyJ/);
    assert.equal(readFileSync(ENVIRONMENT_FILE, "utf8"), serialize(environment));
});

void test("R11: the versioned collection equals what the OpenAPI document generates", async () => {
    const expected = serialize(await generated);
    assert.equal(
        readFileSync(COLLECTION_FILE, "utf8"),
        expected,
        "postman/sgfpc.postman_collection.json está desactualizada: ejecuta npm run postman:export",
    );
});

void test("R11: a changed OpenAPI document produces a different collection", async () => {
    const changed = structuredClone(doc);
    changed.paths["/health"] = { get: { ...(changed.paths["/health"].get as Json), summary: "Otro resumen" } };
    assert.notEqual(serialize(await buildPostmanCollection(changed)), serialize(await generated));
});
