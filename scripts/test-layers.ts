import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parallelHazards } from "./integration-hazards.js";
import { GUARD_FIXTURE_FILES, layerOf } from "./test-inventory.js";
import type { Layer, LayerManifest } from "./test-inventory.js";

export interface Violation {
    rule: string;
    file: string;
    detail: string;
}

export interface LayerRules extends Pick<LayerManifest, "hermeticProcess" | "clockAllowlist"> {
    hermeticService: Record<string, string>;
    layerSupport: Record<string, string>;
    fixedPortAllowlist: Record<string, string>;
    integrationSerial: Record<string, string>;
    integrationQuiet: Record<string, string>;
}

const REAL_SERVICE_USE = [
    /integration\/postgres-test-support/,
    /\bTEST_(?:DATABASE|REDIS)_URL\b/,
    /\bnew (?:Redis|IORedis)\(/,
    /\bnew DataSource\(/,
    /\b(?:connectTestDataSource|openTestDataSource|openReferenceDataSource)\(/,
];
const SPAWNS_APP = /\b(?:spawnTs|spawn|fork)\([^)]*["']src\/(?:server|worker)\.ts["']/;
const TOUCHES_SERVICE =
    /postgres-test-support|\bTEST_(?:DATABASE|REDIS)_URL\b|\bspawnTs\(|\brunCli\(|support\/(?:redis-queue-support|e2e-flow|live-api|perf-support|bola-postgres-(?:harness|shard))|\bREDIS_URL\b/;
const FIXED_PORT = /\blisten\(\s*[1-9]\d*\b|\bPORT:\s*["'][1-9]\d*["']/;
const WALL_CLOCK = /\bMath\.random\(|\bDate\.now\(/;
const FIXED_TMP = /["']\/tmp\/|\b(?:writeFileSync|mkdirSync)\(\s*["'`]\//;
const ABSOLUTE_MS = /\b(?:HEALTH_THRESHOLD_MS|BLOCKED_MIN_MS)\b/;
const ELAPSED_BELOW = /(?:Date\.now\(\)\s*-\s*\w+|performance\.now\(\)\s*-\s*\w+|\belapsed)\s*<=?\s*(\d[\d_]*)\b/g;
const WALL_CLOCK_LIMIT_MS = 1000;
const LIVE_API_FILE = "tests/support/live-api.ts";
const LIVE_HELPER_COPY = /\b(?:function|const)\s+(?:liveCall|liveRequest|registerLive)\b/;
const LAYER_DIRS = new Set(["integration", "e2e", "timing", "support", "contracts", "types"]);
const LAYER_FIELD: Record<Exclude<Layer, "unit">, string> = {
    integration: "integration",
    e2e: "e2e",
    timing: "timing",
};
const ANY_TEST_SUFFIX = /\.(?:test|itest|e2e|timing)\.ts$/;

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (name.endsWith(".ts")) out.push(full);
    }
    return out;
}

export function readRules(root: string): LayerRules {
    const manifest = JSON.parse(
        readFileSync(resolve(root, "tests", "layer-manifest.json"), "utf8"),
    ) as Partial<LayerRules>;
    return {
        hermeticProcess: manifest.hermeticProcess ?? {},
        clockAllowlist: manifest.clockAllowlist ?? {},
        hermeticService: manifest.hermeticService ?? {},
        layerSupport: manifest.layerSupport ?? {},
        fixedPortAllowlist: manifest.fixedPortAllowlist ?? {},
        integrationSerial: manifest.integrationSerial ?? {},
        integrationQuiet: manifest.integrationQuiet ?? {},
    };
}

function placement(rel: string, rules: LayerRules): Violation[] {
    const parts = rel.split("/");
    const file = `tests/${rel}`;
    if (!ANY_TEST_SUFFIX.test(rel)) {
        if (parts.length === 1) {
            return rel === "helpers.ts" ? [] : [{ rule: "R2c", file, detail: "support module outside tests/support" }];
        }
        if (parts[0] === "integration" && file in rules.layerSupport) return [];
        if (parts[0] === "support" || parts[0] === "contracts" || parts[0] === "types") return [];
        return [{ rule: "R2c", file, detail: "unrecognized test-tree file" }];
    }
    if (parts.length > 2 || (parts.length === 2 && !LAYER_DIRS.has(parts[0]))) {
        return [{ rule: "R2c", file, detail: "test file in an unknown folder" }];
    }
    const layer = layerOf(rel);
    if (!layer) return [{ rule: "R2c", file, detail: "test file outside the folder of its layer" }];
    return [];
}

function clockRules(file: string, source: string, rules: LayerRules): Violation[] {
    const found: Violation[] = [];
    if (WALL_CLOCK.test(source) && !(file in rules.clockAllowlist)) {
        found.push({ rule: "R7", file, detail: "Math.random/Date.now without an injected clock (CLOCK_ALLOWLIST)" });
    }
    if (FIXED_PORT.test(source) && !(file in rules.fixedPortAllowlist)) {
        found.push({ rule: "R7", file, detail: "fixed port" });
    }
    if (FIXED_TMP.test(source)) found.push({ rule: "R7", file, detail: "temporary file at a fixed path" });
    if (ABSOLUTE_MS.test(source))
        found.push({ rule: "R8", file, detail: "absolute health/blocking threshold in unit" });
    for (const match of source.matchAll(ELAPSED_BELOW)) {
        if (Number(match[1].replaceAll("_", "")) <= WALL_CLOCK_LIMIT_MS) {
            found.push({ rule: "R8", file, detail: `wall-clock threshold < ${match[1]} ms in unit` });
        }
    }
    return found;
}

function unitRules(file: string, source: string, rules: LayerRules): Violation[] {
    const found: Violation[] = [];
    if (REAL_SERVICE_USE.some((pattern) => pattern.test(source)) && !(file in rules.hermeticService)) {
        found.push({ rule: "R2a", file, detail: "unit test uses a real Postgres/Redis service" });
    }
    if (SPAWNS_APP.test(source) && !(file in rules.hermeticProcess)) {
        found.push({
            rule: "R2a",
            file,
            detail: "unit test spawns src/server.ts or src/worker.ts (HERMETIC_PROCESS_ALLOWLIST)",
        });
    }
    return [...found, ...clockRules(file, source, rules)];
}

// Un archivo paralelo tiene su propia base: no puede tocar nada que comparta con el grupo serial, que corre a la vez.
function serialRules(root: string, file: string, rules: LayerRules): Violation[] {
    const listed = file in rules.integrationSerial || file in rules.integrationQuiet;
    const found: Violation[] = [];
    if (file in rules.integrationSerial && file in rules.integrationQuiet) {
        found.push({ rule: "R4a", file, detail: "in both integrationSerial and integrationQuiet" });
    }
    if (!listed) {
        for (const hazard of parallelHazards(root, file)) {
            found.push({ rule: "R5", file, detail: `parallel integration file touches a shared resource: ${hazard}` });
        }
    }
    return found;
}

function serialGroupExists(root: string, rules: LayerRules): Violation[] {
    const entries = [...Object.entries(rules.integrationSerial), ...Object.entries(rules.integrationQuiet)];
    return entries.flatMap(([file, reason]) => {
        const found: Violation[] = [];
        if (!file.endsWith(".itest.ts") || !existsSync(resolve(root, file))) {
            found.push({ rule: "R4a", file, detail: "serial group entry is not an existing .itest.ts file" });
        }
        if (reason.trim() === "") {
            found.push({ rule: "R4a", file, detail: "serial group entry without a reason" });
        }
        return found;
    });
}

export function checkLayers(root: string, rules: LayerRules = readRules(root)): Violation[] {
    const testsDir = resolve(root, "tests");
    const violations: Violation[] = serialGroupExists(root, rules);
    for (const full of walk(testsDir)) {
        const rel = relative(testsDir, full).split("\\").join("/");
        const file = `tests/${rel}`;
        violations.push(...placement(rel, rules));
        if (GUARD_FIXTURE_FILES.has(file)) continue;
        const source = readFileSync(full, "utf8");
        if (file !== LIVE_API_FILE && LIVE_HELPER_COPY.test(source)) {
            violations.push({ rule: "R4", file, detail: "local copy of a live-api helper" });
        }
        const layer = layerOf(rel);
        if (!layer || layer === "timing") continue;
        if (layer === "unit") violations.push(...unitRules(file, source, rules));
        else if (layer in LAYER_FIELD && !TOUCHES_SERVICE.test(source)) {
            violations.push({ rule: "R2b", file, detail: `${layer} test touches no real service` });
        }
        if (layer === "integration") violations.push(...serialRules(root, file, rules));
    }
    return violations.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
}

export function main(root = resolve(fileURLToPath(import.meta.url), "..", "..")): number {
    if (!existsSync(resolve(root, "tests", "layer-manifest.json")))
        throw new Error("tests/layer-manifest.json is missing");
    const violations = checkLayers(root);
    for (const item of violations) console.log(`[${item.rule}] ${item.file}: ${item.detail}`);
    console.log(`layer violations: ${String(violations.length)}`);
    return violations.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
