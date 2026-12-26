/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- el documento OpenAPI es JSON dinámico */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

type Json = Record<string, any>;

const doc = buildOpenApiDocument() as Json;

function operation(path: string, method: string): Json {
    return doc.paths[path][method] as Json;
}

function text(value: unknown): string {
    return typeof value === "string" ? value : "";
}

void test("R1, R8: el esquema Error declara los dos codigos y availableInCents entero no negativo", () => {
    const error = doc.components.schemas.Error.properties.error.properties;
    assert.ok((error.code.enum as string[]).includes("insufficient_funds"));
    assert.ok((error.code.enum as string[]).includes("credit_limit_exceeded"));
    assert.deepEqual(error.code.enum, Object.keys(ERROR_MESSAGES));
    const item = error.details.items;
    assert.deepEqual(item.required, ["field", "message"]);
    assert.deepEqual(item.properties.availableInCents, { type: "integer", minimum: 0 });
});

void test("R8: POST, PUT y DELETE de movimientos documentan los codigos nuevos y el 400 por campo", () => {
    const path = "/cuentas/{accountId}/movimientos";
    for (const [target, method] of [
        [path, "post"],
        [`${path}/{movementId}`, "put"],
        [`${path}/{movementId}`, "delete"],
    ] as const) {
        const op = operation(target, method);
        assert.match(text(op.description), /insufficient_funds/, `${method} ${target}`);
        assert.ok(op.responses["409"], `${method} ${target}`);
    }
    for (const [target, method] of [
        [path, "post"],
        [`${path}/{movementId}`, "put"],
    ] as const) {
        const op = operation(target, method);
        assert.match(text(op.description), /credit_limit_exceeded/);
        assert.match(text(op.description), /destinationAccountId/);
        assert.match(text(op.description), /category/);
        assert.ok(op.responses["400"]);
    }
});

void test("R8: la nota del pago de tarjeta distingue el saldo del origen del tope de la deuda", () => {
    const description = text(operation("/cuentas/{id}/pagos", "post").description);
    assert.match(description, /insufficient_funds/);
    assert.match(description, /availableInCents/);
    assert.match(description, /409 `conflict` de mensaje fijo, sin el máximo/);
    assert.doesNotMatch(description, /el mensaje del 409 es fijo y no incluye el máximo/);
});

void test("R8: las operaciones afectadas por el mapeo global mencionan el codigo que responden", () => {
    const expectations: [string, string, string][] = [
        ["/inversiones/{id}/aportes", "post", "insufficient_funds"],
        ["/inversiones/{id}/aportes", "post", "credit_limit_exceeded"],
        ["/compras-plazos", "post", "credit_limit_exceeded"],
        ["/deudas-personales", "post", "insufficient_funds"],
        ["/pagos-recurrentes/{id}/confirmaciones", "post", "insufficient_funds"],
        ["/pagos-recurrentes/{id}/confirmaciones", "post", "credit_limit_exceeded"],
    ];
    for (const [path, method, code] of expectations) {
        assert.match(text(operation(path, method).description), new RegExp(code), `${method} ${path}`);
    }
    assert.match(text(doc.components.responses.Conflict.description), /insufficient_funds/);
});
