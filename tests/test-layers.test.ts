import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { checkLayers, readRules } from "../scripts/test-layers.js";
import type { LayerRules } from "../scripts/test-layers.js";
import { syntheticTree } from "./support/synthetic-tree.js";

const ROOT = join(import.meta.dirname, "..");
const EMPTY_RULES: LayerRules = {
    hermeticProcess: {},
    hermeticService: {},
    layerSupport: {},
    fixedPortAllowlist: {},
    clockAllowlist: {},
};
const CLEAN_UNIT = 'import { test } from "node:test";\nvoid test("x", () => undefined);\n';
const REAL_ITEST = 'import { connectTestDataSource } from "./postgres-test-support.js";\nvoid connectTestDataSource;\n';

function violationsOf(files: Record<string, string>, rules: LayerRules = EMPTY_RULES) {
    const tree = syntheticTree(files);
    try {
        return checkLayers(tree.root, rules);
    } finally {
        tree.dispose();
    }
}

void test("R2: el arbol real de pruebas no tiene violaciones de capas", () => {
    assert.deepEqual(checkLayers(ROOT, readRules(ROOT)), []);
});

void test("R2a mutacion: un unit que importa postgres-test-support, lee TEST_REDIS_URL o lanza el servidor falla", () => {
    const found = violationsOf({
        "a.test.ts": 'import { openTestDataSource } from "./integration/postgres-test-support.js";\n',
        "b.test.ts": "const url = process.env.TEST_REDIS_URL;\nvoid url;\n",
        "c.test.ts": 'spawnTs("src/server.ts", [], {});\n',
    });
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R2a tests/a.test.ts", "R2a tests/b.test.ts", "R2a tests/c.test.ts"],
    );
});

void test("R2a: la lista cerrada con motivo permite el proceso hermetico y nada mas", () => {
    const files = {
        "c.test.ts": 'spawnTs("src/server.ts", [], {});\n',
        "d.test.ts": 'spawnTs("src/worker.ts", [], {});\n',
    };
    const found = violationsOf(files, { ...EMPTY_RULES, hermeticProcess: { "tests/c.test.ts": "memoria" } });
    assert.deepEqual(
        found.map((item) => item.file),
        ["tests/d.test.ts"],
    );
});

void test("R2b mutacion: un itest o e2e que no toca ningun servicio real falla", () => {
    const found = violationsOf({
        "integration/a.itest.ts": CLEAN_UNIT,
        "e2e/b.e2e.ts": CLEAN_UNIT,
        "integration/c.itest.ts": REAL_ITEST,
    });
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R2b tests/e2e/b.e2e.ts", "R2b tests/integration/a.itest.ts"],
    );
});

void test("R2c mutacion: pruebas fuera de su carpeta y modulos de soporte sueltos fallan", () => {
    const found = violationsOf({
        "integration/stray.test.ts": CLEAN_UNIT,
        "misplaced.itest.ts": REAL_ITEST,
        "timing/x.test.ts": CLEAN_UNIT,
        "loose-support.ts": "export const x = 1;\n",
        "helpers.ts": "export const y = 1;\n",
        "support/ok.ts": "export const z = 1;\n",
        "other/thing.test.ts": CLEAN_UNIT,
    });
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        [
            "R2c tests/integration/stray.test.ts",
            "R2c tests/loose-support.ts",
            "R2c tests/misplaced.itest.ts",
            "R2c tests/other/thing.test.ts",
            "R2c tests/timing/x.test.ts",
        ],
    );
});

void test("R7: puertos fijos, reloj de pared y archivos temporales fijos en unit fallan salvo lista justificada", () => {
    const files = {
        "port.test.ts": "server.listen(3000);\n",
        "clock.test.ts": "const now = Date.now();\nvoid now;\n",
        "random.test.ts": "const n = Math.random();\nvoid n;\n",
        "tmp.test.ts": 'writeFileSync("/tmp/fixed.txt", "x");\n',
    };
    const found = violationsOf(files);
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R7 tests/clock.test.ts", "R7 tests/port.test.ts", "R7 tests/random.test.ts", "R7 tests/tmp.test.ts"],
    );
    const allowed = violationsOf(files, {
        ...EMPTY_RULES,
        clockAllowlist: { "tests/clock.test.ts": "x", "tests/random.test.ts": "y" },
        fixedPortAllowlist: { "tests/port.test.ts": "z" },
    });
    assert.deepEqual(
        allowed.map((item) => item.file),
        ["tests/tmp.test.ts"],
    );
});

void test("R8: un unit con umbral absoluto de reloj de pared menor a 1000 ms o con las constantes de RNF02 falla", () => {
    const found = violationsOf(
        {
            "elapsed.test.ts": "assert.ok(elapsed < 600);\n",
            "since.test.ts": "assert.ok(Date.now() - started < 100);\n",
            "perf.test.ts": "assert.ok(performance.now() - t0 <= 1_000);\n",
            "constant.test.ts": "const HEALTH_THRESHOLD_MS = 250;\n",
            "ok.test.ts": "assert.ok(elapsed < 5000);\n",
        },
        { ...EMPTY_RULES, clockAllowlist: { "tests/since.test.ts": "n" } },
    );
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R8 tests/constant.test.ts", "R8 tests/elapsed.test.ts", "R8 tests/perf.test.ts", "R8 tests/since.test.ts"],
    );
});

void test("R4 mutacion: una copia local de los helpers de live-api en un test o soporte falla y live-api.ts no", () => {
    const found = violationsOf({
        "support/live-api.ts": "export async function liveCall() {}\nexport async function registerLive() {}\n",
        "support/copy.ts": "export async function registerLive() {}\n",
        "integration/own.itest.ts": `${REAL_ITEST}async function liveCall() {}\n`,
    });
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R4 tests/integration/own.itest.ts", "R4 tests/support/copy.ts"],
    );
});
