import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import * as paramSchemas from "../src/presentation/schemas/param-schemas.js";
import { collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";
import { assertUuidCaseParams, rowsOnePerResource, rowsWithPathIds } from "./support/uuid-case-params.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

const PRESENTATION = join(import.meta.dirname, "..", "src", "presentation");
// Estos tres leen la URL o un nombre de archivo, nunca un id de recurso.
const MAY_READ_PARAMS = new Set(["route-params.ts", "request-validation.ts", "docs-routes.ts", "error-handlers.ts"]);

function sourcesUnder(dir: string): { file: string; text: string }[] {
    return readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return sourcesUnder(full);
        return name.endsWith(".ts") ? [{ file: name, text: readFileSync(full, "utf8") }] : [];
    });
}

const paramSchemaEntries = Object.entries(paramSchemas).filter(([, value]) => value instanceof z.ZodObject) as [
    string,
    z.ZodObject,
][];

void test("R7: todo id de ruta se lee con routeParams y un esquema de param-schemas, nunca con req.params", () => {
    const schemaNames = new Set(paramSchemaEntries.map(([name]) => name));
    assert.ok(schemaNames.size >= 5);
    const rogue: string[] = [];
    let calls = 0;
    for (const { file, text } of sourcesUnder(PRESENTATION)) {
        if (!MAY_READ_PARAMS.has(file) && /\breq\.params\b|\.params\[/.test(text))
            rogue.push(`${file}: lee req.params`);
        for (const match of text.matchAll(/\brouteParams\(\s*([\w.]+)/g)) {
            calls += 1;
            if (!schemaNames.has(match[1])) rogue.push(`${file}: routeParams con ${match[1]}`);
        }
    }
    assert.ok(calls >= 80, `solo ${String(calls)} llamadas a routeParams`);
    assert.deepEqual(rogue, []);
});

void test("R7: cada parametro de las rutas registradas es un campo de param-schemas, salvo el archivo de la documentacion", () => {
    const fields = new Set(paramSchemaEntries.flatMap(([, schema]) => Object.keys(schema.shape)));
    const used = new Set<string>();
    for (const route of collectRoutes(app.app)) {
        for (const match of route.path.matchAll(/:(\w+)/g)) used.add(match[1]);
    }
    used.delete("file");
    assert.deepEqual(
        [...used].filter((name) => !fields.has(name)),
        [],
    );
    assert.ok(used.size >= 5);
});

void test("R7: el analizador de ids da la misma salida con mayusculas, minusculas y mezcla en cada campo de cada esquema", () => {
    const lower = "0f8fad5b-d9cb-469f-a165-70867728950e";
    for (const [name, schema] of paramSchemaEntries) {
        const input = (value: string): Record<string, string> =>
            Object.fromEntries(Object.keys(schema.shape).map((field) => [field, value]));
        const expected = schema.parse(input(lower));
        assert.deepEqual(schema.parse(input(lower.toUpperCase())), expected, name);
        assert.deepEqual(schema.parse(input("0F8FAD5B-d9cb-469F-A165-70867728950E")), expected, name);
        assert.equal(
            Object.values(expected as Record<string, string>).every((value) => value === lower),
            true,
            name,
        );
    }
});

void test("R3/R5: un id en mayusculas da lo mismo que en minusculas para dueno, ajeno, administrador y fantasma en cada recurso", async () => {
    assert.ok(rowsWithPathIds().length >= 60);
    const rows = rowsOnePerResource();
    assert.ok(rows.length >= 20, `solo ${String(rows.length)} recursos con ids en la ruta`);
    assert.ok((await assertUuidCaseParams(app, rows)) > rows.length * 3);
});
