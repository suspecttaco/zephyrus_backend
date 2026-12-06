import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, REALTIME_OPERATION } from "../src/presentation/openapi/openapi.js";

const path = new URL("../CHANGELOG.md", import.meta.url);
const text = existsSync(path) ? readFileSync(path, "utf8") : "";

const RELEASES = [
    ["1.0.0-final", "2026-12-05"],
    ["0.5.0-e5.1", "2026-12-01"],
    ["0.4.0-e4.2", "2026-11-29"],
    ["0.4.0-e4.1", "2026-11-25"],
    ["0.3.0-e3.2", "2026-11-22"],
    ["0.3.0-e3.1", "2026-11-17"],
    ["0.2.0-e2.2", "2026-11-15"],
    ["0.2.0-e2.1", "2026-11-12"],
    ["0.1.0-e1.2", "2026-11-08"],
    ["0.1.0-e1.1", "2026-11-05"],
] as const;

void test("R12: existe, abre con la cabecera y reserva la seccion Sin publicar solo con subsecciones previstas", () => {
    assert.ok(text.length > 0, "falta CHANGELOG.md");
    assert.match(text, /^# Changelog\n/);
    assert.ok(text.includes("https://keepachangelog.com/es-ES/1.1.0/"));
    const unreleased = /## \[Sin publicar\]\n([\s\S]*?)\n## \[/.exec(text)?.[1] ?? "x";
    const titles = [...unreleased.matchAll(/^### (.+)$/gm)].map((match) => match[1].trim());
    assert.ok(titles.every((title) => ["Añadido", "Cambiado", "Corregido", "Seguridad"].includes(title)));
    assert.equal(unreleased.replace(/^### .+$|^- .+$/gm, "").trim(), "");
});

void test("R12: las diez secciones aparecen en orden descendente con la fecha de su tag", () => {
    const headings = [...text.matchAll(/^## \[(\d[^\]]*)\] - (\d{4}-\d{2}-\d{2})$/gm)].map((m) => [m[1], m[2]]);
    assert.deepEqual(
        headings,
        RELEASES.map((release) => [...release]),
    );
    for (const [version] of RELEASES) {
        assert.ok(text.includes(`[${version}]: https://github.com/DesarrolloBackend-2026-402/23122722/`), version);
    }
    assert.ok(text.includes("v0.2.0-e2.2-fix"));
});

void test("R12: solo usa subsecciones previstas y ninguna esta vacia", () => {
    const allowed = new Set(["Añadido", "Cambiado", "Corregido", "Seguridad"]);
    const sections = text.split(/^## \[/m).slice(1);
    for (const section of sections) {
        for (const body of section.split(/^### /m).slice(1)) {
            const [title, ...rest] = body.split("\n");
            assert.ok(allowed.has(title.trim()), title);
            assert.match(rest.join("\n"), /^- /m, `subseccion vacia: ${title}`);
        }
    }
});

void test("R12: no menciona herramientas de asistencia, documentos privados ni despliegue externo", () => {
    const forbidden =
        /claude|anthropic|openai|copilot|gpt|agente|asistente|\bIA\b|inteligencia artificial|co-authored|generated with|specs\/|notes\/|progress\/|despliegue (externo|en producci[oó]n)/i;
    assert.doesNotMatch(text, forbidden);
});

void test("la version 1.0.0 solo aparece en la cabecera y los enlaces de 1.0.0-final y en la linea de la version", () => {
    const stray = text
        .split("\n")
        .filter((line) => line.includes("1.0.0"))
        .filter(
            (line) => !/^## \[1\.0\.0-final\]|^\[(1\.0\.0-final|Sin publicar)\]:|^- .*versión `?1\.0\.0`?/i.test(line),
        );
    assert.deepEqual(stray, []);
});

void test("R12: cada ruta HTTP citada existe en el documento OpenAPI", () => {
    const documented = new Set(
        [...OPENAPI_OPERATIONS, REALTIME_OPERATION].map((op) => `${op.method.toUpperCase()} ${op.path}`),
    );
    const cited = [...text.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/(?:api\/v1|reportes)[^`\s]*)`/g)];
    assert.ok(cited.length > 15, `solo ${String(cited.length)} rutas citadas`);
    for (const [, method, route] of cited) {
        const key = `${method} ${route.replace(/^\/api\/v1/, "")}`;
        assert.ok(documented.has(key), `${key} no está en OpenAPI`);
    }
});
