import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Si un cambio alcanza mas pruebas que esto, la verificacion rapida deja de serlo: se ejecutan las de nombre y se avisa.
const MAX_TESTS = 40;
const SMOKE_TESTS = ["tests/accounts.test.ts", "tests/authorization.test.ts", "tests/openapi-docs.test.ts"];
const CHECKED_EXTENSIONS = /\.(?:ts|mjs|js)$/;
const FORMAT_EXTENSIONS = /\.(?:ts|mjs|js|json|md|yml|yaml)$/;
const BOLA_TRIGGERS = [
    /^src\/presentation\/(?:routes|controllers)\//,
    /^src\/application\//,
    /^tests\/support\/bola-/,
    /^tests\/bola-/,
];
const SERVICE_TRIGGERS = [/^src\/infrastructure\/postgres\//, /migrations\//];
// Carpetas demasiado genericas para relacionar un archivo con una prueba por nombre.
const GENERIC_SEGMENTS = new Set([
    "src",
    "application",
    "domain",
    "infrastructure",
    "presentation",
    "use-cases",
    "memory",
]);

export interface Plan {
    unitTests: string[];
    lintFiles: string[];
    formatFiles: string[];
    bolaSample: boolean;
    bolaChanged: string[];
    warnings: string[];
}

export interface Workspace {
    unitTests: readonly string[];
    sourceOf: (file: string) => string;
}

const stem = (file: string): string => basename(file).replace(/\.(?:test|itest|e2e|timing)?\.?(?:ts|mjs|js)$/, "");

export function importersOf(file: string, workspace: Workspace): string[] {
    const target = stem(file);
    const pattern = new RegExp(`from\\s+["'][^"']*/${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.js["']`);
    return workspace.unitTests.filter((test) => pattern.test(workspace.sourceOf(test)));
}

function byName(file: string, workspace: Workspace): string[] {
    const parts = file.split("/");
    const names = [stem(file), ...parts.slice(0, -1).filter((part) => !GENERIC_SEGMENTS.has(part) && part.length > 3)];
    return workspace.unitTests.filter((test) => names.some((name) => basename(test).includes(name)));
}

export function planFor(changed: readonly string[], workspace: Workspace, exists: (file: string) => boolean): Plan {
    const present = changed.filter((file) => exists(file));
    const unit = new Set<string>();
    const warnings: string[] = [];
    let overflow = false;
    for (const file of present) {
        if (file.startsWith("tests/") && file.endsWith(".test.ts")) {
            unit.add(file);
            continue;
        }
        if (!file.startsWith("src/") && !file.startsWith("tests/support/") && file !== "tests/helpers.ts") continue;
        const related = new Set([...byName(file, workspace), ...importersOf(file, workspace)]);
        if (related.size > MAX_TESTS) {
            overflow = true;
            const named = byName(file, workspace);
            const rest = [...related].filter((test) => !named.includes(test)).sort();
            for (const test of [...named, ...rest].slice(0, MAX_TESTS)) unit.add(test);
        } else {
            for (const test of related) unit.add(test);
        }
    }
    if (overflow)
        warnings.push("un cambio alcanza muchas pruebas: se ejecutan las primeras 40; corre npm test antes de cerrar");
    if (unit.size === 0) for (const test of SMOKE_TESTS) if (workspace.unitTests.includes(test)) unit.add(test);
    if (present.some((file) => SERVICE_TRIGGERS.some((pattern) => pattern.test(file)))) {
        warnings.push(
            "cambia Postgres o migraciones: corresponde la integracion (npm run test:integration -- <archivo>)",
        );
    }
    const bolaChanged = present.filter((file) => BOLA_TRIGGERS.some((pattern) => pattern.test(file)));
    return {
        unitTests: [...unit].sort(),
        lintFiles: present.filter((file) => CHECKED_EXTENSIONS.test(file) && !file.startsWith("scripts/official/")),
        formatFiles: present.filter((file) => FORMAT_EXTENSIONS.test(file)),
        bolaSample: bolaChanged.length > 0,
        bolaChanged,
        warnings,
    };
}

export function realWorkspace(root: string): Workspace {
    const unitTests = readdirSync(join(root, "tests"))
        .filter((name) => name.endsWith(".test.ts"))
        .sort()
        .map((name) => `tests/${name}`);
    const cache = new Map<string, string>();
    return {
        unitTests,
        sourceOf: (file) => {
            const cached = cache.get(file);
            if (cached !== undefined) return cached;
            const text = readFileSync(join(root, file), "utf8");
            cache.set(file, text);
            return text;
        },
    };
}

export function main(argv: readonly string[], root = resolve(fileURLToPath(import.meta.url), "..", "..")): number {
    const changed = (argv[0] ?? "").split("\n").filter((line) => line.trim() !== "");
    const plan = planFor(changed, realWorkspace(root), (file) => existsSync(join(root, file)));
    console.log(JSON.stringify(plan));
    return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    process.exitCode = main(process.argv.slice(2));
