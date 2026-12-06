import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCatalog, coveredFields, surfaceFields, UNMEASURED_FIELDS } from "../scripts/perf/query-catalog.js";
import type { PerfFixtures } from "../scripts/perf/synthetic-data.js";

const FIXTURES: PerfFixtures = {
    profile: "ci",
    hotGroupId: "11111111-1111-4111-8111-111111111111",
    averageGroupId: "22222222-2222-4222-8222-222222222222",
    adminUserId: "33333333-3333-4333-8333-333333333333",
    adminEmail: "perf-user-1@example.test",
    secondUserId: "44444444-4444-4444-8444-444444444444",
    categoryId: "c0000000-0000-4000-8000-000000000008",
    expenseIds: ["55555555-5555-4555-8555-555555555555"],
    participationExpenseId: "55555555-5555-4555-8555-555555555555",
    month: "2025-06",
    rangeFrom: new Date("2025-01-01T00:00:00.000Z"),
    rangeTo: new Date("2025-04-01T00:00:00.000Z"),
};

void test("el catálogo cubre cada filtro y orden de los puertos de búsqueda salvo los documentados", () => {
    const covered = coveredFields(buildCatalog(FIXTURES));
    const missing = surfaceFields().filter((field) => !covered.has(field) && !UNMEASURED_FIELDS.includes(field));
    assert.deepEqual(missing, []);
});

void test("los nombres del catálogo son únicos y cubren las doce consultas, el peor caso incluido", () => {
    const names = buildCatalog(FIXTURES).map((entry) => entry.name);
    assert.equal(new Set(names).size, names.length);
    for (let query = 1; query <= 12; query += 1) {
        assert.ok(
            names.some((name) => name.startsWith(`Q${String(query)}-`)),
            `Q${String(query)} is missing`,
        );
    }
    assert.ok(names.includes("Q1-expenses-default-hot-worst"));
    assert.ok(names.includes("Q6-settlements-default-hot-worst"));
    assert.ok(names.includes("Q1-expenses-default-avg-p1"));
});

void test("las entradas declaran índices esperados cuando se comprueba su plan y una nota cuando se eximen", () => {
    for (const entry of buildCatalog(FIXTURES)) {
        if (entry.planChecked) assert.ok(entry.expectedIndexes.length > 0, entry.name);
        else assert.ok((entry.note ?? "").length > 20, entry.name);
    }
});
