import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { globalMovementListQuerySchema } from "../src/presentation/schemas/all-movements-schemas.js";
import { movementListQuerySchema } from "../src/presentation/schemas/movement-schemas.js";

const SCHEMAS = [
    ["por cuenta", movementListQuerySchema],
    ["global", globalMovementListQuerySchema],
] as const;

function outcome(schema: (typeof SCHEMAS)[number][1], query: Record<string, unknown>) {
    try {
        return { ok: true as const, value: parseSearchQuery(schema, query) };
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return { ok: false as const, details: error.details };
    }
}

for (const [name, schema] of SCHEMAS) {
    void test(`R2 ${name}: q se recorta y acepta de 1 a 100 caracteres, unicode y emoji`, () => {
        const accepted: [unknown, string][] = [
            ["a", "a"],
            ["  super  ", "super"],
            ["\ttab-externa\n", "tab-externa"],
            ["a".repeat(100), "a".repeat(100)],
            ["  " + "a".repeat(100) + "  ", "a".repeat(100)],
            ["Ñandú á", "Ñandú á"],
            ["café ☕", "café ☕"],
            ["100%", "100%"],
            ["a_b\\c", "a_b\\c"],
            ["'; DROP TABLE movements; --", "'; DROP TABLE movements; --"],
        ];
        for (const [input, expected] of accepted) {
            const result = outcome(schema, { q: input });
            assert.ok(result.ok, JSON.stringify(input));
            assert.equal(result.value.q, expected);
        }
    });

    void test(`R2 ${name}: q vacío, solo espacios, largo, repetido o con controles responde un detalle sobre q`, () => {
        const rejected: unknown[] = [
            "",
            "   ",
            "a".repeat(101),
            ["a", "b"],
            "\u0000",
            "ab\u0000cd",
            "ab\ncd",
            "ab\tcd",
            "ab\rcd",
            "ab\u007fcd",
            "ab\u001fcd",
        ];
        for (const input of rejected) {
            const result = outcome(schema, { q: input });
            assert.ok(!result.ok, JSON.stringify(input));
            assert.deepEqual(
                result.details.map((detail) => detail.field),
                ["q"],
                JSON.stringify(input),
            );
        }
        const control = outcome(schema, { q: "ab\ncd" });
        assert.ok(!control.ok);
        assert.deepEqual(control.details, [{ field: "q", message: "Must not contain control characters." }]);
    });

    void test(`R4 ${name}: includeTotals vale false por omisión y solo acepta true o false en minúsculas`, () => {
        const absent = outcome(schema, {});
        assert.ok(absent.ok);
        assert.equal(absent.value.includeTotals, false);
        assert.equal(absent.value.q, undefined);
        for (const [input, expected] of [
            ["true", true],
            ["false", false],
        ] as const) {
            const result = outcome(schema, { includeTotals: input });
            assert.ok(result.ok);
            assert.equal(result.value.includeTotals, expected);
        }
        for (const input of ["TRUE", "1", "0", "yes", "", ["true", "true"]]) {
            const result = outcome(schema, { includeTotals: input });
            assert.ok(!result.ok, JSON.stringify(input));
            assert.deepEqual(
                result.details.map((detail) => detail.field),
                ["includeTotals"],
            );
        }
    });
}
