import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const config = JSON.parse(readFileSync(join(root, ".c8rc.json"), "utf8")) as Record<string, unknown>;
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
    devDependencies: Record<string, string>;
};

void describe("configuracion de cobertura", () => {
    void test("R2: el umbral es 80 en lineas, sentencias, funciones y ramas y se hace cumplir", () => {
        assert.equal(config["check-coverage"], true);
        for (const metric of ["lines", "statements", "functions", "branches"]) {
            assert.equal(config[metric], 80, metric);
        }
    });

    void test("R4: mide todo src/**/*.ts, incluso lo no cargado, y no excluye ningun .ts de src", () => {
        assert.equal(config.all, true);
        assert.deepEqual(config.include, ["src/**/*.ts"]);
        const exclude = config.exclude as string[];
        assert.ok(exclude.includes("**/*.d.ts"));
        assert.ok(exclude.includes("src/**/*.js"));
        for (const pattern of exclude) {
            assert.ok(!/^src\/.*\.ts$/.test(pattern), `${pattern} excluye codigo TypeScript de src`);
        }
        for (const folder of ["tests/**", "scripts/**", "dist/**"]) assert.ok(exclude.includes(folder), folder);
    });

    void test("R5: genera texto, lcov, json-summary y html en coverage/", () => {
        assert.deepEqual([...(config.reporter as string[])].sort(), ["html", "json-summary", "lcov", "text"]);
        assert.equal(config["reports-dir"], "coverage");
        const ignored = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
        assert.ok(ignored.includes("coverage/"));
    });

    void test("R1: test:coverage ejecuta solo la capa unit bajo c8, sin servicios", () => {
        assert.equal(
            manifest.scripts["test:coverage"],
            "NODE_OPTIONS=--max-old-space-size=8192 c8 node --import tsx --test --test-timeout=600000 tests/*.test.ts",
        );
        assert.doesNotMatch(manifest.scripts["test:coverage"], /integration|e2e|timing|require-services/);
    });

    void test("R7: test:coverage:full encadena las tres capas con servicios exigidos", () => {
        assert.equal(manifest.scripts["test:coverage:full"], "node scripts/coverage-full.mjs");
        const script = readFileSync(join(root, "scripts", "coverage-full.mjs"), "utf8");
        assert.match(script, /tests\/\*\.test\.ts/);
        assert.match(script, /tests\/integration\/\*\.itest\.ts/);
        assert.match(script, /tests\/e2e\/\*\.e2e\.ts/);
        assert.match(script, /REQUIRE_SERVICES: process\.env\.REQUIRE_SERVICES \?\? "1"/);
        assert.doesNotMatch(script, /timing/);
    });

    void test("R12: c8 es devDependency con version exacta", () => {
        assert.match(manifest.devDependencies.c8, /^\d+\.\d+\.\d+$/);
    });

    void test("R3: c8 propaga el codigo de salida del proceso hijo", () => {
        const run = spawnSync(
            process.execPath,
            [
                join(root, "node_modules", "c8", "bin", "c8.js"),
                "--check-coverage=false",
                "--reporter=none",
                "--clean=false",
                "--temp-directory",
                join(root, "node_modules", ".cache", "c8-exit-probe"),
                process.execPath,
                "-e",
                "process.exit(3)",
            ],
            { cwd: root, encoding: "utf8" },
        );
        assert.equal(run.status, 3);
    });
});
