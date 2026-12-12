import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { checkLayers, readRules } from "../scripts/test-layers.js";
import type { LayerRules } from "../scripts/test-layers.js";
import { parallelGroupProblems } from "../scripts/integration-hazards.js";
import { parallelEnv } from "../scripts/test-integration.js";
import { syntheticTree } from "./support/synthetic-tree.js";

const ROOT = join(import.meta.dirname, "..");
const EMPTY_RULES: LayerRules = {
    hermeticProcess: {},
    hermeticService: {},
    layerSupport: {},
    fixedPortAllowlist: {},
    clockAllowlist: {},
    integrationSerial: {},
    integrationQuiet: {},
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

void test("R5 mutacion: un itest paralelo que toca Redis, procesos hijos, puerto fijo, la base compartida o sesiones globales falla", () => {
    const files = {
        "integration/queue.itest.ts": `${REAL_ITEST}const redis = new Redis(url);\nvoid redis;\n`,
        "integration/child.itest.ts": `${REAL_ITEST}spawnTs("src/worker.ts", [], {});\n`,
        "integration/port.itest.ts": `${REAL_ITEST}server.listen(4100);\n`,
        "integration/shared.itest.ts": `${REAL_ITEST}const name = "backend_db_test";\nvoid name;\n`,
        "integration/reset.itest.ts": `${REAL_ITEST}process.env.TEST_DATABASE_URL = "x";\n`,
        "integration/sessions.itest.ts": `${REAL_ITEST}const q = "SELECT 1 FROM pg_stat_activity WHERE state = 'idle'";\nvoid q;\n`,
        "integration/app-name.itest.ts": `${REAL_ITEST}const app = "zephyrus-api";\nvoid app;\n`,
        "integration/plain.itest.ts": REAL_ITEST,
        "integration/scoped.itest.ts": `${REAL_ITEST}const q = "SELECT 1 FROM pg_stat_activity WHERE datname = current_database()";\nvoid q;\n`,
    };
    assert.deepEqual(
        violationsOf(files).map((item) => `${item.rule} ${item.file}`),
        [
            "R5 tests/integration/app-name.itest.ts",
            "R5 tests/integration/child.itest.ts",
            "R5 tests/integration/port.itest.ts",
            "R5 tests/integration/queue.itest.ts",
            "R5 tests/integration/reset.itest.ts",
            "R5 tests/integration/sessions.itest.ts",
            "R5 tests/integration/shared.itest.ts",
        ],
    );
    assert.deepEqual(
        violationsOf(files, {
            ...EMPTY_RULES,
            integrationSerial: {
                "tests/integration/queue.itest.ts": "redis",
                "tests/integration/port.itest.ts": "puerto",
                "tests/integration/shared.itest.ts": "base compartida",
                "tests/integration/reset.itest.ts": "base compartida",
                "tests/integration/app-name.itest.ts": "nombre de aplicacion",
            },
            integrationQuiet: {
                "tests/integration/child.itest.ts": "hijos",
                "tests/integration/sessions.itest.ts": "sesiones",
            },
        }),
        [],
    );
});

void test("R5 mutacion: un helper de tests que abre Redis o lanza procesos contamina al itest paralelo que lo importa", () => {
    const found = violationsOf({
        "support/queue-helper.ts": "export const redis = new IORedis(process.env.REDIS_URL);\n",
        "support/nested.ts": 'export { redis } from "./queue-helper.js";\n',
        "support/proc-helper.ts": 'import { spawn } from "node:child_process";\nexport const run = spawn;\n',
        "integration/direct.itest.ts": `${REAL_ITEST}import "../support/queue-helper.js";\n`,
        "integration/nested.itest.ts": `${REAL_ITEST}import "../support/nested.js";\n`,
        "integration/proc.itest.ts": `${REAL_ITEST}import { run } from "../support/proc-helper.js";\nvoid run;\n`,
        "integration/clean.itest.ts": REAL_ITEST,
    });
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        [
            "R5 tests/integration/direct.itest.ts",
            "R5 tests/integration/nested.itest.ts",
            "R5 tests/integration/proc.itest.ts",
        ],
    );
    assert.match(found[1].detail, /via tests\/support\/queue-helper\.ts/);
});

void test("R4: la guardia previa del runner rechaza una tanda paralela que toca Redis o procesos", () => {
    const tree = syntheticTree({
        "integration/ok.itest.ts": "export {};\n",
        "integration/redis.itest.ts": "const redis = new IORedis(process.env.TEST_REDIS_URL);\nvoid redis;\n",
        "integration/child.itest.ts": 'spawnTs("src/worker.ts", [], {});\n',
    });
    try {
        assert.deepEqual(
            parallelGroupProblems(tree.root, [
                "tests/integration/ok.itest.ts",
                "tests/integration/redis.itest.ts",
                "tests/integration/child.itest.ts",
            ]),
            [
                "tests/integration/redis.itest.ts: Redis compartido",
                "tests/integration/child.itest.ts: procesos hijos o CLI",
            ],
        );
    } finally {
        tree.dispose();
    }
});

void test("R4: una entrada del grupo serial inexistente, ajena a integracion o sin motivo falla", () => {
    const found = violationsOf(
        { "integration/real.itest.ts": REAL_ITEST },
        {
            ...EMPTY_RULES,
            integrationSerial: {
                "tests/integration/real.itest.ts": " ",
                "tests/integration/missing.itest.ts": "motivo",
                "tests/real.test.ts": "motivo",
            },
        },
    );
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R4a tests/integration/missing.itest.ts", "R4a tests/integration/real.itest.ts", "R4a tests/real.test.ts"],
    );
});

void test("R4: un archivo no puede estar a la vez en el grupo serial y en el silencioso", () => {
    const found = violationsOf(
        { "integration/both.itest.ts": REAL_ITEST },
        {
            ...EMPTY_RULES,
            integrationSerial: { "tests/integration/both.itest.ts": "a" },
            integrationQuiet: { "tests/integration/both.itest.ts": "b" },
        },
    );
    assert.deepEqual(
        found.map((item) => `${item.rule} ${item.file}`),
        ["R4a tests/integration/both.itest.ts"],
    );
});

void test("R4: la tanda paralela corre sin REDIS_URL, TEST_REDIS_URL ni PORT y con una base por archivo", () => {
    const env = parallelEnv({ REDIS_URL: "redis://x", TEST_REDIS_URL: "redis://y", PORT: "3000", KEEP: "1" });
    assert.deepEqual(env, { KEEP: "1", TEST_DB_PER_FILE: "1" });
});
