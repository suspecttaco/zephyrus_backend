import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import type { ExecutiveReportData } from "../src/application/executive-report-data.js";
import { createDocumentRenderers } from "../src/infrastructure/compute/documents/index.js";
import { ANA, GENERATED_MS, bigData, emptyData, sampleData } from "./support/export-data.js";
import { readPdfText } from "./support/export-readers.js";
import { toolAvailable, withTempFile } from "./support/external-tools.js";

const renderers = createDocumentRenderers();

async function render(data: ExecutiveReportData = sampleData()) {
    const bytes = await renderers.pdf(buildExecutiveDocument(data));
    return { bytes, pdf: readPdfText(bytes) };
}

void test("R1/R6: %PDF- al inicio, %%EOF al final y A4 vertical", async () => {
    const { pdf, bytes } = await render();
    assert.match(pdf.raw, /^%PDF-/);
    assert.match(pdf.raw.trimEnd(), /%%EOF$/);
    assert.match(pdf.raw, /\/MediaBox \[0 0 595\.28 841\.89\]/);
    assert.ok(bytes.length > 1000);
});

void test("R6: título, hogar, periodo y las seis secciones en orden", async () => {
    const { pdf } = await render();
    const order = [
        "Reporte ejecutivo del hogar",
        "Hogar: Casa Ñandú",
        "Periodo: 01/06/2026 al 30/11/2026",
        "Generado: 25/11/2026 13:45 (America/Mexico_City)",
        "Resumen ejecutivo",
        "Balance del hogar",
        "Distribución del gasto",
        "Gasto contra presupuesto",
        "Analítica del gasto",
        "Deudas netas simplificadas",
    ].map((line) => pdf.lines.indexOf(line));
    assert.ok(
        order.every((index) => index >= 0),
        JSON.stringify(order),
    );
    assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
    );
});

void test("R6/R7: importes formateados, porcentajes, meses y nombres con tildes", async () => {
    const { pdf } = await render();
    for (const expected of [
        "$4,701.49",
        "-$2,500.00",
        "$0.00",
        "$3,500.00",
        "116.67%",
        "-59.98%",
        "N/D",
        "sep 2026",
        "oct 2026",
        "Casa Ñandú",
        "Ana Pérez",
        "Beto Núñez",
        "Ex miembro (33333333)",
        "Comida",
        "Transporte",
        "Le deben",
        "Sí",
    ]) {
        assert.ok(pdf.lines.includes(expected), `falta ${expected}`);
    }
    assert.ok(pdf.lines.includes("- Beto Núñez paga $2,500.00 a Ana Pérez"));
});

void test("R6: las columnas solo-xlsx no aparecen: ni ids ni desglose mensual por miembro", async () => {
    const { pdf } = await render();
    assert.ok(!pdf.text.includes(ANA));
    assert.ok(!pdf.lines.includes("Id de usuario"));
    assert.ok(!pdf.lines.some((line) => line.startsWith("Pagó 2026-")));
    assert.ok(pdf.lines.includes("Comparativa por miembro"));
});

void test("R6: el pie Página n de m es consistente con el número de páginas", async () => {
    const { pdf } = await render(bigData(300));
    assert.ok(pdf.pageCount > 3);
    const footers = pdf.pages.map((lines) => lines.filter((line) => /^Página \d+ de \d+$/.test(line)));
    assert.deepEqual(
        footers.map((page) => page.length),
        footers.map(() => 1),
    );
    footers.forEach((page, index) => {
        assert.equal(page[0], `Página ${String(index + 1)} de ${String(pdf.pageCount)}`);
    });
    assert.equal(pdf.pages.length, pdf.pageCount);
    for (const lines of pdf.pages) assert.ok(lines.includes("Generado el 25/11/2026 13:45"));
});

void test("R6: las tablas largas repiten el encabezado al cambiar de página", async () => {
    const { pdf } = await render(bigData(300));
    const pagesWithHeader = pdf.pages.filter((lines) => lines.includes("% del total")).length;
    const pagesWithRows = pdf.pages.filter((lines) => lines.some((line) => /^Categoría \d+$/.test(line))).length;
    assert.ok(pagesWithRows >= 3);
    assert.ok(pagesWithHeader >= pagesWithRows, `${String(pagesWithHeader)} < ${String(pagesWithRows)}`);
    const total = pdf.lines.filter((line) => /^Categoría \d+$/.test(line)).length;
    assert.equal(total, 300);
});

void test("R7: lo no Latin-1 sale como ? y el español se conserva; los controles se eliminan", async () => {
    const data = sampleData();
    data.group.name = "Casa 日本 😀 €";
    data.memberNames[0] = { userId: ANA, name: "Ana\u0000 “Pé”" };
    const { pdf } = await render(data);
    assert.ok(pdf.lines.includes("Hogar: Casa ?? ? ?"), pdf.lines.slice(0, 4).join("|"));
    assert.ok(pdf.lines.includes("Ana ?Pé?"));
    const spanish = sampleData();
    spanish.group.name = "ñ áéíóú ¿ ¡ Ü";
    assert.ok((await render(spanish)).pdf.lines.includes("Hogar: ñ áéíóú ¿ ¡ Ü"));
});

void test("R6: metadatos solo con título y asunto fijos y CreationDate igual a la generación; sin autor", async () => {
    const { pdf } = await render();
    const entry = (key: string): string => {
        const ref = new RegExp(`/${key} (\\d+) 0 R`).exec(pdf.raw);
        assert.ok(ref, key);
        const object = new RegExp(`\\n${ref[1]} 0 obj\\n([^\\n]*)\\n`).exec(pdf.raw);
        assert.ok(object, `objeto de ${key}`);
        return object[1];
    };
    assert.ok(entry("Title").startsWith("("));
    assert.ok(entry("Subject").startsWith("("));
    assert.doesNotMatch(pdf.raw, /\/Author/);
    assert.doesNotMatch(pdf.raw, /\/Keywords/);
    assert.doesNotMatch(pdf.raw, new RegExp(ANA));
    const stamp = new Date(GENERATED_MS)
        .toISOString()
        .replace(/[-:T]|\.\d+Z/g, "")
        .slice(0, 14);
    assert.equal(entry("CreationDate"), `(D:${stamp}Z)`);
});

void test("R8: la misma entrada produce bytes idénticos", async () => {
    const first = await render();
    const second = await render();
    assert.deepEqual(first.bytes, second.bytes);
    const later = sampleData();
    later.generatedAtMs += 60_000;
    assert.notDeepEqual((await render(later)).bytes, first.bytes);
});

void test("R1: un hogar vacío produce un PDF válido con la nota Sin datos en el periodo", async () => {
    const { pdf } = await render(emptyData());
    assert.ok(pdf.lines.includes("Sin datos en el periodo"));
    assert.ok(pdf.lines.includes("Hogar saldado"));
    assert.ok(pdf.lines.includes("$0.00"));
});

void test("R6: el PDF también lo lee pdftotext cuando está disponible", async (t) => {
    if (!toolAvailable("pdftotext") || !toolAvailable("pdfinfo")) {
        t.diagnostic("pdftotext no disponible: comprobación externa omitida");
        return;
    }
    const { bytes } = await render(bigData(300));
    const text = withTempFile(bytes, "r.pdf", (path) =>
        spawnSync("pdftotext", ["-layout", path, "-"], { encoding: "utf8" }),
    );
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Casa Ñandú/);
    assert.match(text.stdout, /\$4,701\.49/);
    assert.match(text.stdout, /Página 1 de \d+/);
    const info = withTempFile(bytes, "r.pdf", (path) => spawnSync("pdfinfo", [path], { encoding: "utf8" }));
    assert.match(info.stdout, /Page size:\s+595\.28 x 841\.89 pts \(A4\)/);
    assert.doesNotMatch(info.stdout, /Author/);
});
