import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const json = (file: string): Record<string, unknown> => JSON.parse(read(file)) as Record<string, unknown>;

void test("R15: tsconfig.check.json cubre src, tests y scripts, no emite y extiende el tsconfig principal", () => {
    const check = json("tsconfig.check.json") as {
        extends: string;
        include: string[];
        compilerOptions: Record<string, unknown>;
    };
    assert.equal(check.extends, "./tsconfig.json");
    assert.equal(check.compilerOptions.noEmit, true);
    assert.deepEqual(check.include, ["src/**/*", "tests/**/*.ts", "scripts/**/*.ts"]);
});

void test("R15: el tsconfig de build sigue limitado a src y a dist, sin pruebas ni scripts", () => {
    const build = json("tsconfig.json") as { include: string[]; compilerOptions: Record<string, unknown> };
    assert.deepEqual(build.include, ["src/**/*"]);
    assert.equal(build.compilerOptions.rootDir, "src");
    assert.equal(build.compilerOptions.outDir, "dist");
    const scripts = (json("package.json") as { scripts: Record<string, string> }).scripts;
    assert.equal(scripts.build, "tsc");
    assert.equal(scripts["typecheck:tests"], "tsc --noEmit -p tsconfig.check.json");
});

void test("R15: init.sh ejecuta typecheck:tests justo después de typecheck", () => {
    const lines = read("init.sh").split("\n");
    const at = lines.indexOf("npm run typecheck");
    assert.ok(at >= 0);
    assert.equal(lines[at + 1], "npm run typecheck:tests");
});

void test("R16: ESLint cubre scripts/ y las reglas contra any siguen activas", () => {
    const config = read("eslint.config.js");
    assert.doesNotMatch(config, /ignores:\s*\[[^\]]*"scripts\/"/);
    assert.match(config, /"@typescript-eslint\/no-explicit-any": "error"/);
});
