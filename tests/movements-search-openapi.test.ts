import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
};

const OPERATIONS = [
    ["/cuentas/{accountId}/movimientos", "MovementPage"],
    ["/movimientos", "GlobalMovementPage"],
] as const;

const parameters = (path: string): Record<string, Json> =>
    Object.fromEntries((doc.paths[path].get.parameters as Json[]).map((item) => [String(item.name), item]));

for (const [path, pageSchema] of OPERATIONS) {
    void test(`R12: ${path} declara q e includeTotals como parámetros opcionales derivados del esquema`, () => {
        const declared = parameters(path);
        assert.equal(declared.q.required, false);
        assert.equal((declared.q.schema as Json).type, "string");
        assert.equal((declared.q.schema as Json).minLength, 1);
        assert.equal((declared.q.schema as Json).maxLength, 100);
        assert.notEqual(declared.includeTotals.required, true);
        assert.deepEqual((declared.includeTotals.schema as Json).enum, ["true", "false"]);
    });

    void test(`R12: ${path} explica búsqueda literal, 100 caracteres y semántica de totales en su descripción`, () => {
        const description = String(doc.paths[path].get.description);
        for (const fragment of [
            "literal",
            "100 caracteres",
            "no distingue mayúsculas",
            "includeTotals=true",
            "sin dirección",
        ]) {
            assert.ok(description.includes(fragment), fragment);
        }
    });

    void test(`R12: ${pageSchema} declara totals como $ref opcional a MovementTotals`, () => {
        const page = doc.components.schemas[pageSchema] as { required: string[]; properties: Record<string, Json> };
        assert.deepEqual(page.properties.totals, { $ref: "#/components/schemas/MovementTotals" });
        assert.ok(!page.required.includes("totals"));
        assert.deepEqual(page.required, ["data", "page", "limit", "total", "totalPages"]);
    });
}

void test("R12: MovementTotals exige las siete claves enteras", () => {
    const totals = doc.components.schemas.MovementTotals as { required: string[]; properties: Record<string, Json> };
    assert.deepEqual(totals.required, [
        "incomeInCents",
        "expenseInCents",
        "transferInCents",
        "netInCents",
        "incomeCount",
        "expenseCount",
        "transferCount",
    ]);
    for (const key of totals.required) assert.equal(totals.properties[key].type, "integer", key);
});
