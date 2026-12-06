import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainAggregate, DomainEventType } from "../src/domain/domain-event-types.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { serializeDomainEvent } from "../src/presentation/serializers.js";
import { makeEvent } from "./support/domain-events.js";

const doc: unknown = buildOpenApiDocument();

function at(root: unknown, ...path: string[]): unknown {
    let current = root;
    for (const key of path) {
        if (typeof current !== "object" || current === null) return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

const operation = at(doc, "paths", "/eventos", "get");

interface Parameter {
    name: string;
    required: boolean;
    schema: Record<string, unknown>;
}

void test("R24: GET /eventos esta documentada, protegida y solo con GET", () => {
    assert.deepEqual(Object.keys(at(doc, "paths", "/eventos") as object), ["get"]);
    assert.equal(at(operation, "operationId"), "listDomainEvents");
    assert.deepEqual(at(operation, "tags"), ["Eventos"]);
    assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
    assert.ok((at(doc, "tags") as { name: string }[]).some((tag) => tag.name === "Eventos"));
    assert.equal(OPENAPI_OPERATIONS.filter((candidate) => candidate.path === "/eventos").length, 1);
});

void test("R24: documenta 200, 400, 401, 403, 404 y 405 mas default, con no-store en el 200", () => {
    assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
        "200",
        "400",
        "401",
        "403",
        "404",
        "405",
        "default",
    ]);
    assert.equal(
        at(operation, "responses", "200", "content", "application/json", "schema", "$ref"),
        "#/components/schemas/DomainEventPage",
    );
    assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    assert.equal(at(operation, "responses", "400", "$ref"), "#/components/responses/BadRequest");
    assert.equal(at(operation, "responses", "405", "$ref"), "#/components/responses/MethodNotAllowed");
});

void test("R24: los parametros son exactamente los del esquema de la consulta y ninguno es obligatorio", () => {
    const list = at(operation, "parameters") as Parameter[];
    const params = Object.fromEntries(list.map((param) => [param.name, param]));
    assert.deepEqual(Object.keys(params).sort(), [
        "agregado",
        "agregadoId",
        "from",
        "grupo",
        "limit",
        "order",
        "page",
        "sortBy",
        "tipo",
        "to",
    ]);
    for (const param of list) assert.equal(param.required, false, param.name);
    assert.deepEqual(params.tipo.schema.enum, Object.values(DomainEventType));
    assert.deepEqual(params.agregado.schema.enum, Object.values(DomainAggregate));
    assert.deepEqual(params.sortBy.schema.enum, ["sequence", "occurredAt"]);
    assert.equal(params.sortBy.schema.default, "sequence");
    assert.equal(params.limit.schema.maximum, 100);
    assert.equal(params.limit.schema.default, 20);
    assert.equal(params.page.schema.default, 1);
});

void test("R24: el esquema DomainEvent coincide con las llaves del DTO y no incluye ipAddress, before ni after", () => {
    const schema = at(doc, "components", "schemas", "DomainEvent") as { properties: object; required: string[] };
    const dto = serializeDomainEvent({ sequence: 1, event: makeEvent() });
    assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(dto).sort());
    assert.deepEqual([...schema.required].sort(), Object.keys(dto).sort());
    assert.doesNotMatch(JSON.stringify(schema), /ipAddress|before|after/);
    assert.deepEqual(at(doc, "components", "schemas", "DomainEventType", "enum"), Object.values(DomainEventType));
    assert.deepEqual(at(doc, "components", "schemas", "DomainAggregate", "enum"), Object.values(DomainAggregate));
    assert.equal(at(doc, "components", "schemas", "DomainEvent", "properties", "groupId", "nullable"), true);
    const page = at(doc, "components", "schemas", "DomainEventPage", "properties") as object;
    assert.deepEqual(Object.keys(page), ["data", "page", "limit", "total", "totalPages"]);
});
