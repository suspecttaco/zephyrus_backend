import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const readme = readFileSync(new URL("../_old_README.md", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
};

void test("R13: el README documenta cada script test:* con su comando", () => {
    const scripts = Object.keys(manifest.scripts).filter((name) => name.startsWith("test:"));
    assert.deepEqual(scripts.sort(), [
        "test:all",
        "test:coverage",
        "test:coverage:full",
        "test:e2e",
        "test:integration",
        "test:inventory",
        "test:layers",
        "test:order",
        "test:timing",
    ]);
    for (const name of scripts) assert.ok(readme.includes(`npm run ${name}`), `falta en el README: npm run ${name}`);
});

void test("R13: el README describe las cuatro capas, REQUIRE_SERVICES, la regla de no duplicacion y el flujo E2E", () => {
    for (const needle of [
        "tests/*.test.ts",
        "tests/integration/*.itest.ts",
        "tests/e2e/*.e2e.ts",
        "tests/timing/*.timing.ts",
        "REQUIRE_SERVICES=1",
        "tests/layer-manifest.json",
        "tests/support/",
        "auth, hogar, gasto repartido, deuda, liquidación y reportes",
    ]) {
        assert.ok(readme.includes(needle), `falta en el README: ${needle}`);
    }
});

void test("R13: el README no afirma cobertura formal de las capas", () => {
    const section = readme.slice(readme.indexOf("## Pruebas por capas"), readme.indexOf("## Integración continua"));
    assert.ok(section.length > 0);
    assert.doesNotMatch(section, /cobertura de \d+ ?%|Jest|umbral del 70/i);
});
