import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Limite por prueba (guardia contra cuelgues, con margen sobre la celda BOLA y el doble por la instrumentacion de V8).
const layers = [
    ["--import", "tsx", "--test", "--test-timeout=600000", "tests/*.test.ts"],
    [
        "--import",
        "tsx",
        "--import",
        "./tests/support/require-services.ts",
        "--test",
        "--test-timeout=840000",
        "--test-concurrency=1",
        "tests/integration/*.itest.ts",
    ],
    [
        "--import",
        "tsx",
        "--import",
        "./tests/support/require-services.ts",
        "--test",
        "--test-timeout=600000",
        "--test-concurrency=1",
        "tests/e2e/*.e2e.ts",
    ],
];

const dataDir = mkdtempSync(join(tmpdir(), "sgfpc-v8-"));
const env = { ...process.env, NODE_V8_COVERAGE: dataDir, REQUIRE_SERVICES: process.env.REQUIRE_SERVICES ?? "1" };

let failed = false;
for (const args of layers) {
    // Un shell expande las globs igual que en los scripts de package.json.
    const run = spawnSync(["node", ...args].join(" "), { env, stdio: "inherit", shell: true });
    if (run.status !== 0) failed = true;
}

// Con las tres capas el volumen de datos de V8 supera el heap por defecto de Node al fusionarlo.
const reportHeapMb = "8192";
const report = spawnSync("npx", ["c8", "report", "--temp-directory", dataDir], {
    env: {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=${reportHeapMb}`.trim(),
    },
    stdio: "inherit",
});
process.exit(failed ? 1 : (report.status ?? 1));
