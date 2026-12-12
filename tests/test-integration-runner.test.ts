import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
    defaultConcurrency,
    listIntegrationFiles,
    planBatches,
    readGroups,
    validateGroups,
} from "../scripts/test-integration.js";
import type { Groups } from "../scripts/test-integration.js";
import { parallelGroupProblems } from "../scripts/integration-hazards.js";

const ROOT = join(import.meta.dirname, "..");
const FILES = [
    "tests/integration/a.itest.ts",
    "tests/integration/b.itest.ts",
    "tests/integration/c.itest.ts",
    "tests/integration/d.itest.ts",
];
const GROUPS: Groups = {
    serial: { "tests/integration/b.itest.ts": "usa Redis" },
    quiet: { "tests/integration/d.itest.ts": "mide latencias" },
};

void test("R4: los archivos del manifiesto van en serie o en silencio y el resto en paralelo, sin perder ni repetir ninguno", () => {
    const plan = planBatches(FILES, GROUPS);
    assert.deepEqual(plan.parallel, ["tests/integration/a.itest.ts", "tests/integration/c.itest.ts"]);
    assert.deepEqual(plan.serial, ["tests/integration/b.itest.ts"]);
    assert.deepEqual(plan.quiet, ["tests/integration/d.itest.ts"]);
});

void test("R4: el arbol real reparte todos los archivos de integracion exactamente una vez", () => {
    const files = listIntegrationFiles(ROOT);
    const groups = readGroups(ROOT);
    const plan = planBatches(files, groups);
    const placed = [...plan.parallel, ...plan.serial, ...plan.quiet];
    assert.equal(placed.length, files.length);
    assert.equal(new Set(placed).size, files.length);
    assert.deepEqual(validateGroups(files, groups), []);
    assert.ok(plan.parallel.length > plan.serial.length + plan.quiet.length);
});

void test("R4: los filtros por nombre restringen la seleccion en todas las tandas", () => {
    const plan = planBatches(FILES, GROUPS, ["b.itest", "c.itest", "d.itest"]);
    assert.deepEqual(plan.parallel, ["tests/integration/c.itest.ts"]);
    assert.deepEqual(plan.serial, ["tests/integration/b.itest.ts"]);
    assert.deepEqual(plan.quiet, ["tests/integration/d.itest.ts"]);
    assert.deepEqual(planBatches(FILES, { serial: {}, quiet: {} }, ["no-existe"]), {
        parallel: [],
        serial: [],
        quiet: [],
    });
});

void test("R4: el runner rechaza un archivo serial inexistente, sin motivo o repetido en dos grupos", () => {
    assert.deepEqual(validateGroups(FILES, { serial: { "tests/integration/zzz.itest.ts": "motivo" }, quiet: {} }), [
        "tests/integration/zzz.itest.ts: el archivo del grupo serial no existe",
    ]);
    assert.deepEqual(validateGroups(FILES, { serial: {}, quiet: { "tests/integration/a.itest.ts": "  " } }), [
        "tests/integration/a.itest.ts: el grupo quiet exige un motivo",
    ]);
    assert.deepEqual(
        validateGroups(FILES, {
            serial: { "tests/integration/a.itest.ts": "x" },
            quiet: { "tests/integration/a.itest.ts": "y" },
        }),
        ["tests/integration/a.itest.ts: esta a la vez en el grupo serial y en el silencioso"],
    );
    assert.deepEqual(validateGroups(FILES, GROUPS), []);
});

void test("R4: la concurrencia por defecto es min(6, CPU/2), se configura y nunca agota las conexiones de Postgres", () => {
    assert.equal(defaultConcurrency({}, 16), 6);
    assert.equal(defaultConcurrency({}, 4), 2);
    assert.equal(defaultConcurrency({}, 1), 1);
    assert.equal(defaultConcurrency({ TEST_CONCURRENCY: "3" }, 16), 3);
    assert.equal(defaultConcurrency({ TEST_CONCURRENCY: "abc" }, 16), 6);
    assert.ok(defaultConcurrency({ TEST_CONCURRENCY: "500" }, 16) * 5 <= 80);
});

void test("R4: el arbol real pasa la guardia previa de la tanda paralela", () => {
    const plan = planBatches(listIntegrationFiles(ROOT), readGroups(ROOT));
    assert.deepEqual(parallelGroupProblems(ROOT, plan.parallel), []);
});
