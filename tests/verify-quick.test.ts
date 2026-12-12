import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { importersOf, planFor } from "../scripts/verify-quick-plan.js";
import type { Workspace } from "../scripts/verify-quick-plan.js";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "verify-quick.sh");

function workspace(sources: Record<string, string>): Workspace {
    return { unitTests: Object.keys(sources).sort(), sourceOf: (file) => sources[file] };
}

const WORKSPACE = workspace({
    "tests/accounts.test.ts": 'import { createAccount } from "../src/application/use-cases/create-account.js";',
    "tests/authorization.test.ts": "",
    "tests/openapi-docs.test.ts": "",
    "tests/movements-export.test.ts":
        'import { exportMovements } from "../src/application/use-cases/export-movements.js";',
    "tests/loans-http.test.ts": 'import { x } from "../src/presentation/controllers/loans-controller.js";',
    "tests/unrelated.test.ts": "",
});
const everything = (): boolean => true;

void test("R9: un archivo de src se relaciona con las pruebas que lo importan y con las de su nombre", () => {
    const plan = planFor(["src/application/use-cases/create-account.ts"], WORKSPACE, everything);
    assert.deepEqual(plan.unitTests, ["tests/accounts.test.ts"]);
    assert.deepEqual(importersOf("src/application/use-cases/export-movements.ts", WORKSPACE), [
        "tests/movements-export.test.ts",
    ]);
    const byName = planFor(["src/presentation/controllers/loans-controller.ts"], WORKSPACE, everything);
    assert.deepEqual(byName.unitTests, ["tests/loans-http.test.ts"]);
});

void test("R9: una prueba cambiada se ejecuta y los archivos inexistentes se ignoran", () => {
    const plan = planFor(
        ["tests/unrelated.test.ts", "tests/gone.test.ts"],
        WORKSPACE,
        (file) => file !== "tests/gone.test.ts",
    );
    assert.deepEqual(plan.unitTests, ["tests/unrelated.test.ts"]);
    assert.deepEqual(plan.lintFiles, ["tests/unrelated.test.ts"]);
});

void test("R9: sin pruebas relacionadas se ejecuta la lista fija de humo", () => {
    const plan = planFor(["README.md"], WORKSPACE, everything);
    assert.deepEqual(plan.unitTests, [
        "tests/accounts.test.ts",
        "tests/authorization.test.ts",
        "tests/openapi-docs.test.ts",
    ]);
    assert.deepEqual(plan.formatFiles, ["README.md"]);
    assert.deepEqual(plan.lintFiles, []);
});

void test("R9: la muestra BOLA solo se pide si cambian rutas, controladores, casos de uso o soporte de la matriz", () => {
    const touched = planFor(["src/presentation/routes/loans-routes.ts"], WORKSPACE, everything);
    assert.equal(touched.bolaSample, true);
    assert.deepEqual(touched.bolaChanged, ["src/presentation/routes/loans-routes.ts"]);
    assert.equal(planFor(["src/domain/money.ts", "scripts/verify-quick.sh"], WORKSPACE, everything).bolaSample, false);
    assert.equal(planFor(["tests/support/bola-matrix.ts"], WORKSPACE, everything).bolaSample, true);
});

void test("R9: un cambio en Postgres o migraciones avisa de la integracion y no la ejecuta", () => {
    const plan = planFor(["src/infrastructure/postgres/migrations/1-x.ts"], WORKSPACE, everything);
    assert.equal(plan.warnings.length, 1);
    assert.match(plan.warnings[0], /integracion/);
});

void test("R9: si un cambio alcanza demasiadas pruebas se limita a las de nombre y avisa", () => {
    const many: Record<string, string> = { "tests/core.test.ts": "" };
    for (let index = 0; index < 60; index++)
        many[`tests/user-${String(index)}.test.ts`] = 'import { a } from "./support/shared.js";';
    const plan = planFor(["tests/support/shared.ts"], workspace(many), everything);
    assert.ok(plan.unitTests.length <= 40);
    assert.match(plan.warnings.join("\n"), /npm test/);
});

const ALL_OK = {
    VERIFY_QUICK_TYPECHECK_CMD: "true",
    VERIFY_QUICK_TYPECHECK_TESTS_CMD: "true",
    VERIFY_QUICK_LINT_CMD: "true",
    VERIFY_QUICK_FORMAT_CMD: "true",
    VERIFY_QUICK_LAYERS_CMD: "true",
    VERIFY_QUICK_UNIT_CMD: "true",
    VERIFY_QUICK_FILES: "tests/accounts.test.ts",
};

function run(overrides: Record<string, string>) {
    return spawnSync("bash", [SCRIPT], {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, ...ALL_OK, ...overrides },
    });
}

void test("R9: el script imprime el tiempo de cada paso, avisa que no sustituye a init.sh y sale con 0", () => {
    const result = run({});
    assert.equal(result.status, 0, result.stderr);
    for (const label of ["typecheck", "typecheck:tests", "test:layers", "pruebas unitarias afectadas"]) {
        assert.match(result.stdout, new RegExp(`${label}: \\d+ s`));
    }
    assert.match(result.stdout, /NO sustituye a \.\/init\.sh/);
});

void test("R9: el script se detiene en el primer paso que falla y sale distinto de 0", () => {
    const result = run({ VERIFY_QUICK_TYPECHECK_TESTS_CMD: "false" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /FALLO en 'typecheck:tests'/);
    assert.doesNotMatch(result.stdout, /test:layers/);
    assert.doesNotMatch(result.stdout, /verify:quick OK/);
});
