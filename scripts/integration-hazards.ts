import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// Un archivo de la tanda paralela tiene su propia base, pero todo lo siguiente se comparte con el grupo serial, que corre a la vez.
const SHARED_RESOURCES: [string, RegExp][] = [
    [
        "Redis compartido",
        /\b(?:TEST_)?REDIS_URL\b|\bnew (?:Redis|IORedis)\(|redis-queue-support|redis:\/\/|from\s+["'](?:ioredis|bullmq)["']/,
    ],
    [
        "procesos hijos o CLI",
        /(?<![\w.])(?:spawnTs|runCli|spawn|fork|execFile|execSync|spawnSync)\(|child_process|e2e-flow|live-api/,
    ],
    ["puerto fijo", /\blisten\(\s*[1-9]\d*\b|\bPORT:\s*["'][1-9]\d*["']/],
];
const SHARED_DATABASE: [string, RegExp][] = [
    ["base compartida por nombre", /\bbackend_db(?:_ref)?_test\b|DEFAULT_TEST_DATABASE_URL/],
    ["sobrescribe TEST_DATABASE_URL", /\bTEST_DATABASE_URL\s*=[^=]|delete\s+process\.env\.TEST_DATABASE_URL/],
    ["nombre de aplicacion exacto del servidor", /["']zephyrus-api["']/],
];
const SESSION_VIEW = /pg_stat_activity[\s\S]{0,200}/g;
const SCOPED_TO_OWN_DATABASE = /datname\s*=\s*current_database\(\)/;
const IMPORT_SPECIFIER = /(?:\bfrom|\bimport\s*\(?)\s*["'](\.{1,2}\/[^"']+)["']/g;

function resolveImport(from: string, specifier: string): string | undefined {
    const base = resolve(dirname(from), specifier);
    const candidates = [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, join(base, "index.ts")];
    return candidates.find((candidate) => candidate.endsWith(".ts") && existsSync(candidate));
}

function testTreeImports(file: string, root: string, seen: Set<string>): void {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_SPECIFIER)) {
        const target = resolveImport(file, match[1]);
        if (target && relative(root, target).startsWith("tests")) testTreeImports(target, root, seen);
    }
}

// Sigue los imports relativos dentro de tests/: un helper que abre Redis o lanza un proceso contamina a quien lo importa.
export function parallelHazards(root: string, file: string): string[] {
    const entry = resolve(root, file);
    const seen = new Set<string>();
    testTreeImports(entry, root, seen);
    const hazards: string[] = [];
    for (const path of seen) {
        const source = readFileSync(path, "utf8");
        const where = path === entry ? "" : ` (via ${relative(root, path)})`;
        for (const [label, pattern] of SHARED_RESOURCES) {
            if (pattern.test(source)) hazards.push(`${label}${where}`);
        }
        if (path === entry) {
            for (const [label, pattern] of SHARED_DATABASE) if (pattern.test(source)) hazards.push(label);
            const unscoped = (source.match(SESSION_VIEW) ?? []).some((window) => !SCOPED_TO_OWN_DATABASE.test(window));
            if (unscoped) hazards.push("consulta de sesiones de todo el servidor");
        }
    }
    return [...new Set(hazards)];
}

export function parallelGroupProblems(root: string, files: readonly string[]): string[] {
    return files.flatMap((file) => parallelHazards(root, file).map((hazard) => `${file}: ${hazard}`));
}
