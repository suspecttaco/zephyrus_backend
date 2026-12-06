import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const doc = readFileSync(join(root, "docs", "entrega.md"), "utf8");
const readme = readFileSync(join(root, "_old_README.md"), "utf8");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
};

function section(title: string): string {
    const match = new RegExp(`\\n## ${title}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(doc);
    assert.ok(match, `falta la seccion ${title}`);
    return match[1];
}

function slug(heading: string): string {
    return heading
        .replace(/`/g, "")
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-");
}

function readmeAnchors(): Set<string> {
    const anchors = new Set<string>();
    let fenced = false;
    for (const line of readme.split("\n")) {
        if (line.startsWith("```")) fenced = !fenced;
        const heading = !fenced && /^#{1,6} (.+)$/.exec(line);
        if (heading) anchors.add(slug(heading[1]));
    }
    return anchors;
}

function nonBlankBlocks(text: string, size: number): Set<string> {
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const blocks = new Set<string>();
    for (let i = 0; i + size <= lines.length; i++) blocks.add(lines.slice(i, i + size).join("\n"));
    return blocks;
}

void describe("guia de entrega", () => {
    void test("tiene las cinco secciones: instalar, levantar, operar, verificar y pendiente de documentar", () => {
        for (const title of ["Instalar", "Levantar", "Operar", "Verificar", "Pendiente de documentar"]) {
            assert.ok(section(title).trim().length > 0, title);
        }
    });

    void test("cada npm run citado existe en package.json", () => {
        const cited = [...doc.matchAll(/npm run ([a-z0-9:-]+)/g)].map((m) => m[1]);
        assert.ok(cited.length > 20);
        for (const script of cited) assert.ok(script in manifest.scripts, `npm run ${script} no existe`);
    });

    void test("cada ruta de archivo citada existe", () => {
        const paths = [...doc.matchAll(/`((?:\.\.\/)?(?:scripts|docs|src|tests|perf)\/[A-Za-z0-9_./-]+)`/g)].map(
            (m) => m[1],
        );
        const bare = [...doc.matchAll(/`(\.env\.example|init\.sh)`/g)].map((m) => m[1]);
        assert.ok(paths.length + bare.length > 0);
        for (const path of [...paths, ...bare]) {
            const normalized = path.replace(/\/$/, "");
            assert.ok(existsSync(join(root, normalized)), `${path} no existe`);
        }
    });

    void test("los scripts de la raiz del repositorio citados existen", () => {
        const scripts = [...doc.matchAll(/node (scripts\/official\/[a-z0-9_]+\.js)/g)].map((m) => m[1]);
        assert.ok(scripts.length >= 4);
        for (const script of scripts) assert.ok(existsSync(join(root, script)), script);
    });

    void test("cada enlace a una ancla del README resuelve a un encabezado", () => {
        const anchors = readmeAnchors();
        const links = [...doc.matchAll(/\]\(\.\.\/_old_README\.md#([^)]+)\)/g)].map((m) => decodeURIComponent(m[1]));
        assert.ok(links.length >= 10);
        for (const link of links) assert.ok(anchors.has(link), `README sin ancla #${link}`);
    });

    void test("cada enlace interno de la guia apunta a una seccion de la guia", () => {
        const own = new Set([...doc.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1])));
        const links = [...doc.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
        assert.ok(links.length >= 5);
        for (const link of links) assert.ok(own.has(link), `guia sin ancla #${link}`);
    });

    void test("el README enlaza a la guia y el archivo enlazado existe", () => {
        assert.match(readme, /\]\(docs\/entrega\.md\)/);
    });

    void test("no queda nada pendiente de documentar y el release esta cerrado en la version 1.0.0", () => {
        const pending = section("Pendiente de documentar");
        assert.match(pending, /Nada pendiente/);
        assert.match(pending, /v1\.0\.0-final/);
        assert.doesNotMatch(pending, /\|\s*Tema\s*\|/);
        const rest = doc.replace(pending, "");
        assert.doesNotMatch(rest, /despliegue en producci[oó]n/i);
        assert.doesNotMatch(rest, /\bv\d+\.\d+\.\d+-e\d/);
    });

    void test("el canal de tiempo real esta documentado en Levantar, Operar y Verificar y cada WS_ citada existe", () => {
        assert.match(section("Levantar"), /\/api\/v1\/ws/);
        assert.match(section("Operar"), /WS_HEARTBEAT_INTERVAL_MS/);
        assert.match(section("Verificar"), /smoke:realtime/);
        assert.ok(manifest.scripts["smoke:realtime"], "falta el script smoke:realtime");
        assert.ok(readmeAnchors().has("tiempo-real-websockets"), "el README no tiene la seccion de tiempo real");
        const example = readFileSync(join(root, ".env.example"), "utf8");
        const cited = new Set([...doc.matchAll(/\bWS_[A-Z_]+\b/g)].map((match) => match[0]));
        assert.ok(cited.size >= 4);
        for (const name of cited) {
            assert.ok(example.includes(name), `.env.example sin ${name}`);
            assert.ok(readme.includes(`\`${name}\``), `README sin ${name}`);
        }
    });

    void test("no copia del README ningun bloque de nueve lineas seguidas", () => {
        const source = nonBlankBlocks(readme, 9);
        const copied = [...nonBlankBlocks(doc, 9)].filter((block) => source.has(block));
        assert.deepEqual(copied, []);
    });

    void test("el umbral documentado es 80 % y no queda el de 70 %", () => {
        assert.match(doc, /80 %/);
        assert.doesNotMatch(doc, /\b70 ?%/);
    });
});
