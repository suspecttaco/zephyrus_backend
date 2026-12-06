import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import type { OpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { ContractError, createContractValidator } from "./support/openapi-contract.js";
import type { RecordedResponse } from "./support/openapi-contract.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

let app: RbacApp;
let healthResponse: RecordedResponse;
before(async () => {
    app = await startRbacApp();
    const res = await app.send("GET", "/api/v1/health");
    healthResponse = {
        method: "GET",
        path: "/api/v1/health",
        status: res.status,
        headers: res.headers,
        body: await res.json(),
    };
});
after(async () => {
    await app.close();
});

function mutated(change: (doc: OpenApiDocument) => void): OpenApiDocument {
    const copy = structuredClone(buildOpenApiDocument());
    change(copy);
    return copy;
}

void test("R5: a real response validates against its documented schema", () => {
    const result = createContractValidator(buildOpenApiDocument()).validate(healthResponse);
    assert.deepEqual(result, { key: "GET /health", status: "200" });
});

void test("R5: rejects an undocumented route, method and status", () => {
    const validator = createContractValidator(buildOpenApiDocument());
    assert.throws(() => validator.validate({ ...healthResponse, path: "/api/v1/nada" }), /ruta no documentada/);
    assert.throws(() => validator.validate({ ...healthResponse, method: "DELETE" }), /método no documentado/);
    assert.throws(() => validator.validate({ ...healthResponse, status: 418 }), /estado no declarado/);
});

void test("R5: a 4xx validates against the Error schema and an invalid error body is rejected", async () => {
    const res = await app.send("GET", "/api/v1/usuarios");
    const response: RecordedResponse = {
        method: "GET",
        path: "/api/v1/usuarios",
        status: res.status,
        headers: res.headers,
        body: await res.json(),
    };
    const validator = createContractValidator(buildOpenApiDocument());
    assert.deepEqual(validator.validate(response), { key: "GET /usuarios", status: "401" });
    assert.throws(() => validator.validate({ ...response, body: { error: { code: "inventado" } } }), ContractError);
});

void test("R5: the literal path wins over the parametrised template", async () => {
    const res = await app.send("PATCH", "/api/v1/notificaciones/leidas");
    const result = createContractValidator(buildOpenApiDocument()).validate({
        method: "PATCH",
        path: "/api/v1/notificaciones/leidas",
        status: res.status,
        headers: res.headers,
        body: await res.json(),
    });
    assert.deepEqual(result, { key: "PATCH /notificaciones/leidas", status: "401" });
});

void test("R7: fails when the schema gains a required property", () => {
    const doc = mutated((copy) => {
        const health = copy.components.schemas.Health as { required: string[] };
        health.required.push("campoInexistente");
    });
    assert.throws(() => createContractValidator(doc).validate(healthResponse), /campoInexistente/);
});

void test("R7: fails when a property type changes", () => {
    const doc = mutated((copy) => {
        const health = copy.components.schemas.Health as { properties: Record<string, { type: string }> };
        health.properties.status = { type: "integer" };
    });
    assert.throws(() => createContractValidator(doc).validate(healthResponse), /must be integer/);
});

void test("R7: fails when the observed status is removed from the operation", () => {
    const doc = mutated((copy) => {
        const operation = (copy.paths["/health"] as Record<string, { responses: Record<string, unknown> }>).get;
        delete operation.responses["200"];
    });
    assert.throws(() => createContractValidator(doc).validate(healthResponse), /estado no declarado/);
});
