import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type Layer = "unit" | "integration" | "e2e" | "timing";

export const LAYER_SUFFIX: Record<Layer, string> = {
    unit: ".test.ts",
    integration: ".itest.ts",
    e2e: ".e2e.ts",
    timing: ".timing.ts",
};

export const LAYER_DIR: Record<Layer, string> = {
    unit: "",
    integration: "integration",
    e2e: "e2e",
    timing: "timing",
};

export type Classification = "unit" | "contract-adapter" | "service-specific" | "flow" | "timing";

export interface TestFile {
    layer: Layer;
    file: string;
    titles: string[];
    contracts: string[];
    services: string[];
    classification: Classification;
}

export interface LayerManifest {
    hermeticProcess: Record<string, string>;
    sharedContracts: Record<string, { files: string[]; reason: string }>;
    clockAllowlist: Record<string, string>;
    duplicatesJustified: { title: string; files: string[]; reason: string }[];
}

export interface Duplicate {
    kind: "title" | "contract";
    key: string;
    files: string[];
}

// Las pruebas de las guardias llevan en cadenas el código sintético que las guardias deben rechazar.
export const GUARD_FIXTURE_FILES: ReadonlySet<string> = new Set([
    "tests/test-layers.test.ts",
    "tests/test-inventory.test.ts",
]);

const TITLE = /\b(?:test|it)(?:\.(?:only|skip|todo))?\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const CONTRACT_IMPORT = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s+["'](?:\.\.?\/)+contracts\/([\w-]+)\.js["']/g;
// Solo las funciones define* registran escenarios; el resto de las exportaciones son datos o ayudantes.
const SCENARIO_EXPORT = /\bdefine[A-Z]\w*/;
const SERVICE_PATTERNS: [string, RegExp][] = [
    ["postgres", /postgres-test-support|TEST_DATABASE_URL/],
    ["redis", /TEST_REDIS_URL/],
    ["process", /\bspawnTs\s*\(|\brunCli\s*\(/],
];

export function normalizeTitle(title: string): string {
    return title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

export function layerOf(relPath: string): Layer | undefined {
    for (const layer of Object.keys(LAYER_SUFFIX) as Layer[]) {
        if (!relPath.endsWith(LAYER_SUFFIX[layer])) continue;
        return relPath.split("/").length === (LAYER_DIR[layer] === "" ? 1 : 2) ? layer : undefined;
    }
    return undefined;
}

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (name.endsWith(".ts")) out.push(full);
    }
    return out;
}

function classify(layer: Layer, contracts: string[], services: string[]): Classification {
    if (layer === "e2e") return "flow";
    if (layer === "timing") return "timing";
    if (layer === "integration") return contracts.length > 0 ? "contract-adapter" : "service-specific";
    return services.length > 0 ? "service-specific" : "unit";
}

export function scanTests(root: string): TestFile[] {
    const testsDir = resolve(root, "tests");
    const files: TestFile[] = [];
    for (const full of walk(testsDir)) {
        const rel = relative(testsDir, full).split("\\").join("/");
        const layer = layerOf(rel);
        if (!layer || GUARD_FIXTURE_FILES.has(`tests/${rel}`)) continue;
        const source = readFileSync(full, "utf8");
        const titles = [...source.matchAll(TITLE)].map((match) => match[2]).filter((title) => !title.includes("${"));
        const contracts = [
            ...new Set(
                [...source.matchAll(CONTRACT_IMPORT)]
                    .filter((match) => SCENARIO_EXPORT.test(match[1]))
                    .map((match) => match[2]),
            ),
        ].sort();
        const services = SERVICE_PATTERNS.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
        files.push({
            layer,
            file: `tests/${rel}`,
            titles,
            contracts,
            services,
            classification: classify(layer, contracts, services),
        });
    }
    return files.sort((a, b) => a.file.localeCompare(b.file));
}

function stem(file: string): string {
    return file.slice(file.lastIndexOf("/") + 1).replace(/\.(test|itest|e2e|timing)\.ts$/, "");
}

function justifiedFiles(manifest: LayerManifest, files: string[]): boolean {
    return Object.values(manifest.sharedContracts).some((entry) => files.every((file) => entry.files.includes(file)));
}

export function findDuplicates(inventory: TestFile[], manifest: LayerManifest): Duplicate[] {
    const duplicates: Duplicate[] = [];

    const byTitle = new Map<string, { title: string; files: Set<string>; layers: Set<Layer>; count: number }>();
    for (const entry of inventory) {
        for (const title of entry.titles) {
            const key = normalizeTitle(title);
            const slot = byTitle.get(key) ?? { title, files: new Set(), layers: new Set(), count: 0 };
            slot.files.add(entry.file);
            slot.layers.add(entry.layer);
            slot.count += 1;
            byTitle.set(key, slot);
        }
    }
    for (const [key, slot] of byTitle) {
        if (slot.count < 2) continue;
        const files = [...slot.files].sort();
        const listed = manifest.duplicatesJustified.some(
            (item) => normalizeTitle(item.title) === key && files.every((file) => item.files.includes(file)),
        );
        if (listed || justifiedFiles(manifest, files)) continue;
        duplicates.push({ kind: "title", key: slot.title, files });
    }

    // Un mismo contrato ejecutado por archivos de capas distintas debe declararse como compartido.
    const byContract = new Map<string, TestFile[]>();
    for (const entry of inventory) {
        for (const contract of entry.contracts) byContract.set(contract, [...(byContract.get(contract) ?? []), entry]);
    }
    for (const [contract, users] of byContract) {
        if (new Set(users.map((user) => user.layer)).size < 2) continue;
        const files = users.map((user) => user.file).sort();
        const declared = manifest.sharedContracts[contract] as { files: string[]; reason: string } | undefined;
        if (declared && files.every((file) => declared.files.includes(file))) continue;
        duplicates.push({ kind: "contract", key: contract, files });
    }

    // Mismo nombre de archivo en dos capas: es contrato reutilizado solo si el manifiesto lo declara.
    const byStem = new Map<string, TestFile[]>();
    for (const entry of inventory) byStem.set(stem(entry.file), [...(byStem.get(stem(entry.file)) ?? []), entry]);
    for (const [name, users] of byStem) {
        if (new Set(users.map((user) => user.layer)).size < 2) continue;
        const files = users.map((user) => user.file).sort();
        if (justifiedFiles(manifest, files)) continue;
        duplicates.push({ kind: "contract", key: `name:${name}`, files });
    }
    return duplicates;
}

export function readManifest(root: string): LayerManifest {
    return JSON.parse(readFileSync(resolve(root, "tests", "layer-manifest.json"), "utf8")) as LayerManifest;
}

export function formatReport(inventory: TestFile[], duplicates: Duplicate[]): string {
    const lines: string[] = [];
    for (const layer of Object.keys(LAYER_SUFFIX) as Layer[]) {
        const files = inventory.filter((entry) => entry.layer === layer);
        const titles = files.reduce((sum, entry) => sum + entry.titles.length, 0);
        const kinds = new Map<Classification, number>();
        for (const entry of files) kinds.set(entry.classification, (kinds.get(entry.classification) ?? 0) + 1);
        const split = [...kinds].map(([kind, count]) => `${kind}=${String(count)}`).join(" ");
        lines.push(
            `${layer.padEnd(12)} archivos=${String(files.length).padStart(3)} titulos=${String(titles).padStart(4)}  ${split}`,
        );
    }
    lines.push(`duplicados sin justificar: ${String(duplicates.length)}`);
    for (const duplicate of duplicates)
        lines.push(`  [${duplicate.kind}] ${duplicate.key}: ${duplicate.files.join(", ")}`);
    return lines.join("\n");
}

export function main(root = resolve(fileURLToPath(import.meta.url), "..", "..")): number {
    const manifestPath = resolve(root, "tests", "layer-manifest.json");
    if (!existsSync(manifestPath)) throw new Error("tests/layer-manifest.json is missing");
    const inventory = scanTests(root);
    const duplicates = findDuplicates(inventory, readManifest(root));
    console.log(formatReport(inventory, duplicates));
    return duplicates.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
