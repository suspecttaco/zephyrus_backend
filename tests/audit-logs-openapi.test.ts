import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainAggregate, DomainEventType } from "../src/domain/domain-event-types.js";
import { AuditOutcome, SecurityAuditAction, SecurityAuditEntity } from "../src/domain/security-audit-types.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { serializeAuditLog } from "../src/presentation/serializers.js";
import { makeAuditEntry } from "./support/audit-log.js";

const doc: unknown = buildOpenApiDocument();

function at(root: unknown, ...path: string[]): unknown {
    let current = root;
    for (const key of path) {
        if (typeof current !== "object" || current === null) return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

const operation = at(doc, "paths", "/audit-logs", "get");

interface Parameter {
    name: string;
    required: boolean;
    schema: Record<string, unknown>;
}

void test("R18: GET /audit-logs esta documentada, protegida, con la etiqueta de auditoria y solo con GET", () => {
    assert.deepEqual(Object.keys(at(doc, "paths", "/audit-logs") as object), ["get"]);
    assert.equal(at(operation, "operationId"), "listAuditLogs");
    assert.deepEqual(at(operation, "tags"), ["Auditoría"]);
    assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
    assert.ok((at(doc, "tags") as { name: string }[]).some((tag) => tag.name === "Auditoría"));
    assert.equal(OPENAPI_OPERATIONS.filter((candidate) => candidate.path === "/audit-logs").length, 1);
});

void test("R18: documenta 200, 400, 401, 403 y 405 mas default, con no-store en el 200", () => {
    assert.deepEqual(Object.keys(at(operation, "responses") as object).sort(), [
        "200",
        "400",
        "401",
        "403",
        "405",
        "default",
    ]);
    assert.equal(
        at(operation, "responses", "200", "content", "application/json", "schema", "$ref"),
        "#/components/schemas/AuditLogPage",
    );
    assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    assert.equal(at(operation, "responses", "400", "$ref"), "#/components/responses/BadRequest");
    assert.equal(at(operation, "responses", "403", "$ref"), "#/components/responses/Forbidden");
    assert.equal(at(operation, "responses", "405", "$ref"), "#/components/responses/MethodNotAllowed");
});

void test("R18: los parametros son exactamente los del esquema de la consulta, ninguno obligatorio y con descripcion", () => {
    const list = at(operation, "parameters") as (Parameter & { description?: string })[];
    const params = Object.fromEntries(list.map((param) => [param.name, param]));
    assert.deepEqual(Object.keys(params).sort(), [
        "accion",
        "actor",
        "entidad",
        "entidadId",
        "from",
        "limit",
        "order",
        "page",
        "resultado",
        "sortBy",
        "to",
    ]);
    for (const param of list) assert.equal(param.required, false, param.name);
    for (const name of ["accion", "actor", "entidad", "entidadId", "resultado"])
        assert.ok(params[name].description, name);
    assert.deepEqual(params.accion.schema.enum, [
        ...Object.values(DomainEventType),
        ...Object.values(SecurityAuditAction),
    ]);
    assert.deepEqual(params.resultado.schema.enum, Object.values(AuditOutcome));
    assert.deepEqual(params.entidad.schema.enum, [
        ...Object.values(DomainAggregate),
        ...Object.values(SecurityAuditEntity),
    ]);
    assert.deepEqual(params.sortBy.schema.enum, ["sequence", "occurredAt"]);
    assert.equal(params.sortBy.schema.default, "sequence");
    assert.equal(params.limit.schema.maximum, 100);
    assert.equal(params.limit.schema.default, 20);
    assert.equal(params.page.schema.default, 1);
});

void test("R18: el esquema AuditLog coincide con las llaves del DTO e incluye ipAddress, before y after", () => {
    const schema = at(doc, "components", "schemas", "AuditLog") as {
        required: string[];
        properties: Record<string, unknown>;
    };
    const dto = serializeAuditLog({ kind: "domain", sequence: 1, entry: makeAuditEntry() });
    assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(dto).sort());
    assert.deepEqual([...schema.required].sort(), Object.keys(dto).sort());
    for (const key of ["ipAddress", "before", "after"]) assert.ok(key in schema.properties, key);
    const page = at(doc, "components", "schemas", "AuditLogPage") as { properties: Record<string, unknown> };
    assert.deepEqual(Object.keys(page.properties), ["data", "page", "limit", "total", "totalPages"]);
    assert.equal(at(page.properties, "data", "items", "$ref"), "#/components/schemas/AuditLog");
});
