import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SRC = join(import.meta.dirname, "..", "src");
const ENTRY = join(SRC, "infrastructure", "compute", "worker-entry.ts");
const FORBIDDEN = [
    /infrastructure\/postgres/,
    /infrastructure\/connections/,
    /infrastructure\/queue/,
    /infrastructure\/persistence/,
    /infrastructure\/memory/,
    /presentation\//,
    /domain\/repositories/,
    /use-cases\//,
    /^(bullmq|ioredis|express|pg|typeorm)$/,
];
const ALLOWED_PACKAGES = new Set(["workerpool", "node:worker_threads", "pdfkit", "write-excel-file/universal"]);

function importsInSource(source: string): string[] {
    return [...source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)].map((match) => match[1]);
}

function importsOf(file: string): string[] {
    return importsInSource(readFileSync(file, "utf8"));
}

function closure(entry: string): Map<string, string[]> {
    const seen = new Map<string, string[]>();
    const pending = [entry];
    while (pending.length > 0) {
        const file = pending.pop();
        if (file === undefined || seen.has(file)) continue;
        const specifiers = importsOf(file);
        seen.set(file, specifiers);
        for (const specifier of specifiers) {
            if (!specifier.startsWith(".")) continue;
            const target = resolve(dirname(file), specifier.replace(/\.js$/, ".ts"));
            assert.ok(existsSync(target), `${specifier} desde ${file}`);
            pending.push(target);
        }
    }
    return seen;
}

function violationsOf(files: Map<string, string[]>): string[] {
    const found: string[] = [];
    for (const [file, specifiers] of files) {
        for (const specifier of specifiers) {
            for (const pattern of FORBIDDEN) if (pattern.test(specifier)) found.push(`${file} importa ${specifier}`);
            if (!specifier.startsWith(".") && !ALLOWED_PACKAGES.has(specifier)) {
                found.push(`${file} importa el paquete ${specifier}`);
            }
        }
    }
    return found;
}

void test("R12: el worker solo alcanza código puro, sin conexiones, repositorios ni casos de uso", () => {
    const files = closure(ENTRY);
    assert.ok(files.size >= 5);
    assert.deepEqual(violationsOf(files), []);
});

void test("R10: la clausura incluye los generadores de documentos y sus paquetes diferidos", () => {
    const files = closure(ENTRY);
    const all = [...files.values()].flat();
    assert.ok(all.includes("pdfkit"));
    assert.ok(all.includes("write-excel-file/universal"));
    assert.ok([...files.keys()].some((file) => file.includes(join("compute", "documents", "pdf-renderer.ts"))));
});

void test("R10: la lectura de imports reconoce import() diferido, import estático y from", () => {
    assert.deepEqual(importsInSource('const m = await import("pdfkit");'), ["pdfkit"]);
    assert.deepEqual(importsInSource("const m = await import( 'x/y' );"), ["x/y"]);
    assert.deepEqual(importsInSource('import { a } from "./a.js";\nimport "side";'), ["./a.js", "side"]);
});

void test("R10: un import de exceljs o de node:fs en la clausura falla la comprobación", () => {
    const base = new Map([["entry.ts", ["workerpool", "pdfkit", "./documents.js"]]]);
    assert.deepEqual(violationsOf(base), []);
    assert.deepEqual(violationsOf(new Map([["entry.ts", ["exceljs"]]])), ["entry.ts importa el paquete exceljs"]);
    assert.deepEqual(violationsOf(new Map([["entry.ts", ["node:fs"]]])), ["entry.ts importa el paquete node:fs"]);
    assert.deepEqual(violationsOf(new Map([["entry.ts", ["write-excel-file/node"]]])), [
        "entry.ts importa el paquete write-excel-file/node",
    ]);
    assert.ok(violationsOf(new Map([["entry.ts", ["pg"]]])).length > 0);
});

void test("R10: los generadores de documentos no importan fs, red ni procesos ni leen process.env", () => {
    const dir = join(SRC, "infrastructure", "compute", "documents");
    const files = readdirSync(dir).map((name) => join(dir, name));
    assert.ok(files.length >= 4);
    for (const file of files) {
        const source = readFileSync(file, "utf8");
        assert.ok(!source.includes("process.env"), file);
        for (const specifier of importsInSource(source)) {
            assert.doesNotMatch(specifier, /^node:(fs|net|http|https|child_process)/, `${file}: ${specifier}`);
            assert.ok(!/^(fs|net|http|https|child_process)(\/|$)/.test(specifier), `${file}: ${specifier}`);
        }
    }
});

void test("R12: ni el worker ni las tareas leen process.env ni importan Node en application/compute", () => {
    const computeDir = join(SRC, "application", "compute");
    const taskFiles = readdirSync(computeDir, { recursive: true })
        .map((name) => join(computeDir, String(name)))
        .filter((file) => file.endsWith(".ts"));
    for (const file of [ENTRY, ...taskFiles]) {
        assert.ok(!readFileSync(file, "utf8").includes("process.env"), file);
    }
    for (const file of taskFiles) {
        for (const specifier of importsOf(file)) {
            assert.ok(specifier.startsWith("."), `${file}: ${specifier}`);
        }
    }
});
