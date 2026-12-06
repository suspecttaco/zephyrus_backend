import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { isUuid, normalizeId } from "../src/domain/identifiers.js";

const LOWER = "3f2a9c1e-7b4d-4e8a-9c21-5d6e7f8091a2";

void test("R4: normalizeId pasa a minusculas un UUID en mayusculas o mixto", () => {
    assert.equal(normalizeId(LOWER.toUpperCase()), LOWER);
    assert.equal(normalizeId("3F2A9C1E-7b4d-4E8A-9c21-5D6E7F8091a2"), LOWER);
});

void test("R4: normalizeId es idempotente y no toca valores que no son UUID", () => {
    assert.equal(normalizeId(LOWER), LOWER);
    assert.equal(normalizeId(normalizeId(LOWER.toUpperCase())), LOWER);
    for (const value of ["", "ABC", "no-es-uuid", `${LOWER}x`, ` ${LOWER}`, "../ABC"]) {
        assert.equal(normalizeId(value), value);
    }
});

void test("R4: isUuid sigue sin distinguir mayusculas", () => {
    assert.equal(isUuid(LOWER), true);
    assert.equal(isUuid(LOWER.toUpperCase()), true);
    assert.equal(isUuid(LOWER.slice(1)), false);
});

// jose-token-service valida el jti con un patron propio en minusculas: no es la expresion de identificadores de dominio.
void test("R4: el patron UUID aparece una sola vez en src", () => {
    const sourceFiles = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    const src = join(import.meta.dirname, "..", "src");
    const holders = sourceFiles(src)
        .filter((file) => /\.(ts|js)$/.test(file))
        .filter((file) => readFileSync(file, "utf8").includes("[0-9a-f]{12}$/i"))
        .map((file) => relative(src, file).split("\\").join("/"));
    assert.deepEqual(holders, ["domain/identifiers.ts"]);
});
