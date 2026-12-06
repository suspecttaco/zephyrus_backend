import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { findDuplicates, normalizeTitle, readManifest, scanTests } from "../scripts/test-inventory.js";
import type { LayerManifest } from "../scripts/test-inventory.js";
import { syntheticTree } from "./support/synthetic-tree.js";

const ROOT = join(import.meta.dirname, "..");
const EMPTY: LayerManifest = { hermeticProcess: {}, sharedContracts: {}, clockAllowlist: {}, duplicatesJustified: [] };
const contract = (name: string) =>
    `import { defineScenarios } from "${name === "unit" ? "./" : "../"}contracts/shared-contract.js";\ndefineScenarios("x");\n`;

function scanned(files: Record<string, string>) {
    const tree = syntheticTree(files);
    try {
        return scanTests(tree.root);
    } finally {
        tree.dispose();
    }
}

void test("R5: el arbol real no tiene duplicados sin justificar", () => {
    assert.deepEqual(findDuplicates(scanTests(ROOT), readManifest(ROOT)), []);
});

void test("R5: el mismo titulo normalizado en dos capas es un duplicado", () => {
    const inventory = scanned({
        "a.test.ts": 'void test("R4: Recupera el log", () => {});\n',
        "integration/b.itest.ts":
            'import "./postgres-test-support.js";\nvoid test("r4:   recupera el LOG", () => {});\n',
    });
    const found = findDuplicates(inventory, EMPTY);
    assert.equal(found.length, 1);
    assert.equal(found[0].kind, "title");
    assert.deepEqual(found[0].files, ["tests/a.test.ts", "tests/integration/b.itest.ts"]);
    assert.equal(normalizeTitle("R4: Recupera el log"), normalizeTitle("r4:   recupera el LOG"));
});

void test("R5: un contrato compartido por memoria y Postgres se permite solo si el manifiesto lo declara", () => {
    const inventory = scanned({
        "x-memory.test.ts": contract("unit"),
        "integration/x.itest.ts": `import "./postgres-test-support.js";\n${contract("itest")}`,
    });
    assert.equal(findDuplicates(inventory, EMPTY).length, 1);
    const declared: LayerManifest = {
        ...EMPTY,
        sharedContracts: {
            "shared-contract": {
                files: ["tests/x-memory.test.ts", "tests/integration/x.itest.ts"],
                reason: "mismo contrato, otro adaptador",
            },
        },
    };
    assert.deepEqual(findDuplicates(inventory, declared), []);
});

void test("R5: un duplicado de titulo justificado en el manifiesto con su motivo deja de reportarse", () => {
    const inventory = scanned({
        "a.test.ts": 'void test("mismo titulo", () => {});\n',
        "b.test.ts": 'void test("mismo titulo", () => {});\n',
    });
    assert.equal(findDuplicates(inventory, EMPTY).length, 1);
    const justified: LayerManifest = {
        ...EMPTY,
        duplicatesJustified: [
            { title: "mismo titulo", files: ["tests/a.test.ts", "tests/b.test.ts"], reason: "motivo" },
        ],
    };
    assert.deepEqual(findDuplicates(inventory, justified), []);
});

void test("R6: cada itest se clasifica como contract-adapter o service-specific y cada e2e como flow", () => {
    const inventory = scanned({
        "integration/a.itest.ts": `import "./postgres-test-support.js";\n${contract("itest")}`,
        "integration/b.itest.ts": 'import "./postgres-test-support.js";\n',
        "e2e/c.e2e.ts": 'import "../integration/postgres-test-support.js";\n',
        "timing/d.timing.ts": "",
        "e.test.ts": CLEAN,
    });
    const byFile = Object.fromEntries(inventory.map((entry) => [entry.file, entry.classification]));
    assert.deepEqual(byFile, {
        "tests/integration/a.itest.ts": "contract-adapter",
        "tests/integration/b.itest.ts": "service-specific",
        "tests/e2e/c.e2e.ts": "flow",
        "tests/timing/d.timing.ts": "timing",
        "tests/e.test.ts": "unit",
    });
});

void test("R6: en el arbol real los itest que usan un contrato estan declarados y los e2e son flujos", () => {
    const inventory = scanTests(ROOT);
    assert.ok(inventory.filter((entry) => entry.layer === "e2e").every((entry) => entry.classification === "flow"));
    const adapters = inventory.filter((entry) => entry.classification === "contract-adapter");
    assert.ok(adapters.length > 0);
    const manifest = readManifest(ROOT);
    const declared = new Set(Object.values(manifest.sharedContracts).flatMap((entry) => entry.files));
    for (const entry of adapters) assert.ok(declared.has(entry.file), entry.file);
});

const CLEAN = 'void test("x", () => {});\n';
