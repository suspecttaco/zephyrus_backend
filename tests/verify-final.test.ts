import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const path = new URL("../scripts/verify-final.sh", import.meta.url);
const script = readFileSync(path, "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
};

void test("R13: el script falla ante cualquier error y no lo silencia", () => {
    assert.match(script, /^#!\/usr\/bin\/env bash\nset -euo pipefail\n/);
    assert.equal(script.includes("|| true"), false);
    assert.match(script, /^trap cleanup EXIT$/m);
    assert.ok((statSync(path).mode & 0o111) !== 0, "debe ser ejecutable");
});

void test("R13: la sintaxis es valida para bash", () => {
    const result = spawnSync("bash", ["-n", path.pathname]);
    assert.equal(result.status, 0, String(result.stderr));
});

void test("R13: los pasos corren en el orden previsto", () => {
    const steps = [
        "npm run db:up",
        "npm run redis:up",
        "RUN_INTEGRATION=1 REQUIRE_SERVICES=1 ./init.sh",
        "npm run format:check",
        "npm run test:coverage",
        "node dist/server.js",
        "smoke_test.js --deliverable=e4.2",
        "smoke_test.js --deliverable=all",
        "docker compose -f docker-compose.yml config -q",
    ];
    let cursor = -1;
    for (const step of steps) {
        const found = script.indexOf(step);
        assert.ok(found > cursor, `falta o está desordenado: ${step}`);
        cursor = found;
    }
});

void test("R13: no incluye la cobertura completa y se expone como npm run verify:final", () => {
    assert.equal(script.includes("coverage:full"), false);
    assert.equal(pkg.scripts["verify:final"], "bash scripts/verify-final.sh");
});

void test("R13: sin servicios alcanzables falla antes de ejecutar nada y nombra los comandos de arranque", () => {
    const result = spawnSync("bash", [path.pathname], {
        env: { PATH: process.env.PATH ?? "", POSTGRES_PORT: "1", REDIS_PORT: "1" },
        encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm run db:up/);
    assert.equal(result.stdout.includes("==>"), false);
});
