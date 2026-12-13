import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

type Json = Record<string, unknown>;

void test("R19: GET /tablero is documented with its tag, operationId, derived parameters and error codes", () => {
    const operation = OPENAPI_OPERATIONS.find((op) => op.operationId === "getDashboardSummary");
    assert.ok(operation);
    assert.deepEqual(
        [operation.method, operation.path, operation.tag, operation.public],
        ["get", "/tablero", "Tablero", false],
    );
    const doc = buildOpenApiDocument() as unknown as {
        paths: Record<string, Json>;
        components: { schemas: Record<string, Json> };
        tags: { name: string }[];
    };
    const get = doc.paths["/tablero"].get as Json;
    const parameters = get.parameters as { name: string; schema: Json }[];
    assert.deepEqual(parameters.map((p) => p.name).sort(), ["recentLimit", "upcomingDays"]);
    const recent = parameters.find((p) => p.name === "recentLimit");
    assert.deepEqual(
        [recent?.schema.type, recent?.schema.minimum, recent?.schema.maximum, recent?.schema.default],
        ["integer", 1, 50, 10],
    );
    const responses = Object.keys(get.responses as Json).sort();
    for (const code of ["200", "400", "401", "405"]) assert.ok(responses.includes(code), code);
    assert.ok(doc.tags.some((tag) => tag.name === "Tablero"));
});

void test("R19: the schemas exist, reuse GlobalMovement and MovementTotals and the text explains the contract", () => {
    const doc = buildOpenApiDocument() as unknown as {
        paths: Record<string, Json>;
        components: { schemas: Record<string, Json> };
    };
    for (const name of [
        "DashboardSummary",
        "DashboardAccounts",
        "DashboardCard",
        "DashboardHousehold",
        "DashboardPerson",
        "DashboardConceptTotals",
        "DashboardUpcomingItem",
    ]) {
        assert.ok(doc.components.schemas[name], name);
    }
    const summary = JSON.stringify(doc.components.schemas.DashboardSummary);
    assert.ok(summary.includes("#/components/schemas/GlobalMovement"));
    assert.ok(summary.includes("#/components/schemas/MovementTotals"));
    assert.deepEqual(
        Object.keys(doc.components.schemas.DashboardSummary.properties as Json).sort(),
        [
            "accounts",
            "generatedAt",
            "month",
            "monthMovements",
            "netInCents",
            "owed",
            "owes",
            "reconciled",
            "recentMovements",
            "today",
            "upcoming",
        ].sort(),
    );
    const text = JSON.stringify(doc.paths["/tablero"]);
    for (const phrase of ["otro corte", "sin fecha", "instantánea", "correos", "20 hogares"]) {
        assert.ok(text.includes(phrase), phrase);
    }
});
