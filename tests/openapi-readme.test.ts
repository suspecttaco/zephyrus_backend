import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const readme = readFileSync(new URL("../_old_README.md", import.meta.url), "utf8");

void test("R14: the README documents the docs routes, the Postman import and the export command", () => {
    for (const needle of [
        "GET /api/docs",
        "GET /api/docs-json",
        "Authorize",
        "postman/sgfpc.postman_collection.json",
        "postman/sgfpc.postman_environment.json",
        "npm run postman:export",
        "`OPENAPI_OPERATIONS`",
        "rutas heredadas bajo `/api/*` no están documentadas",
    ]) {
        assert.ok(readme.includes(needle), `falta en el README: ${needle}`);
    }
});

void test("N8: the README names both CSV operations documented in OpenAPI", () => {
    for (const needle of ["GET /reportes/exportar/csv", "GET /reports/export-csv", "reports.export-csv"]) {
        assert.ok(readme.includes(needle), `falta en el README: ${needle}`);
    }
});
