import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { serializeHouseholdSummary } from "../src/presentation/serializers.js";
import { assembleSummary } from "../src/domain/household-summary.js";
import { uid } from "./contracts/household-projection-contract.js";

const doc: unknown = buildOpenApiDocument();

function at(root: unknown, ...path: string[]): unknown {
    let current = root;
    for (const key of path) {
        if (typeof current !== "object" || current === null) return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

const PATH = "/grupos/{id}/resumen";
const operation = at(doc, "paths", PATH, "get");

interface Parameter {
    name: string;
    in: string;
    required: boolean;
    schema: Record<string, unknown>;
    description?: string;
}

void test("R17: GET /grupos/{id}/resumen esta documentada, protegida, bajo Hogares y solo con GET", () => {
    assert.deepEqual(Object.keys(at(doc, "paths", PATH) as object), ["get"]);
    assert.equal(at(operation, "operationId"), "getHouseholdSummary");
    assert.deepEqual(at(operation, "tags"), ["Hogares"]);
    assert.deepEqual(at(operation, "security"), [{ bearerAuth: [] }]);
    assert.equal(OPENAPI_OPERATIONS.filter((candidate) => candidate.path === PATH).length, 1);
});

void test("R17: documenta 200, 400, 401, 403, 404 y 405 mas default, con no-store en el 200", () => {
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
        "#/components/schemas/HouseholdSummary",
    );
    assert.deepEqual(at(operation, "responses", "200", "headers", "Cache-Control", "schema", "enum"), ["no-store"]);
    assert.equal(at(operation, "responses", "404", "$ref"), "#/components/responses/NotFound");
});

void test("R17: los parametros son id (ruta) mas from y to opcionales de tipo fecha-hora", () => {
    const list = at(operation, "parameters") as Parameter[];
    assert.deepEqual(list.map((param) => `${param.in}:${param.name}`).sort(), ["path:id", "query:from", "query:to"]);
    for (const param of list.filter((candidate) => candidate.in === "query")) {
        assert.equal(param.required, false, param.name);
        assert.ok(param.description, param.name);
    }
    assert.equal(list.find((param) => param.name === "id")?.required, true);
});

void test("R8: la descripcion declara la consistencia eventual, lo que garantiza y lo que no", () => {
    const description = String(at(operation, "description"));
    assert.match(description, /EVENTUALMENTE CONSISTENTE/);
    assert.match(description, /garantiza orden por secuencia/);
    assert.match(description, /no garantiza lectura de lo escrito/);
    assert.match(description, /consistency\.stale/);
    assert.match(description, /no incluye saldos netos/i);
    assert.match(description, /from <= fecha del gasto < to/);
});

void test("R17: el esquema HouseholdSummary coincide con las llaves del DTO y con los cinco estados", () => {
    const schema = at(doc, "components", "schemas", "HouseholdSummary") as {
        required: string[];
        properties: { data: { required: string[]; properties: Record<string, unknown> } };
    };
    assert.deepEqual(schema.required, ["data"]);
    const dto = serializeHouseholdSummary(
        {
            groupId: uid(1),
            summary: assembleSummary({ count: 0, totalInCents: 0, byCategory: [], byPayer: [] }, []),
            stale: false,
        },
        new Map(),
    );
    const data = schema.properties.data;
    assert.deepEqual(Object.keys(data.properties).sort(), Object.keys(dto).sort());
    assert.deepEqual([...data.required].sort(), Object.keys(dto).sort());
    assert.deepEqual(at(data.properties, "consistency", "properties", "mode", "enum"), ["eventual"]);
    assert.deepEqual(
        at(data.properties, "settlements", "properties", "byStatus", "items", "properties", "status", "enum"),
        Object.values(SettlementStatus),
    );
    assert.deepEqual(Object.keys(at(data.properties, "expenses", "properties") as object), Object.keys(dto.expenses));
    assert.deepEqual(
        Object.keys(at(data.properties, "settlements", "properties") as object),
        Object.keys(dto.settlements),
    );
});
