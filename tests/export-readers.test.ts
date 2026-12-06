import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import PDFDocument from "pdfkit";
import writeXlsxFile from "write-excel-file/universal";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { toolAvailable, withTempFile } from "./support/external-tools.js";

async function sampleXlsx(): Promise<Uint8Array> {
    const blob = await writeXlsxFile([
        {
            sheet: "Año ñandú",
            data: [
                [
                    { value: "Categoría & <más>", type: String, fontWeight: "bold" },
                    { value: "Importe", type: String },
                ],
                [
                    { value: "Niño", type: String },
                    { value: 1234.56, type: Number, format: '"$"#,##0.00;-"$"#,##0.00' },
                ],
                [{ value: "=1+1", type: String }, null, { value: 7, type: Number }],
            ],
        },
        { sheet: "Segunda", data: [[{ value: "Hola", type: String }]] },
    ]).toBlob();
    return new Uint8Array(await blob.arrayBuffer());
}

function samplePdf(): Promise<Uint8Array> {
    const doc = new PDFDocument({ size: "A4", info: { Title: "Prueba" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<Uint8Array>((resolve) => {
        doc.on("end", () => {
            resolve(new Uint8Array(Buffer.concat(chunks)));
        });
    });
    doc.font("Helvetica").fontSize(12).text("Año nuevo: ñandú áéíóú ¿Qué? ¡Sí! $1,234.56", 50, 50);
    doc.addPage().text("Segunda página -7.5%", 50, 50);
    doc.end();
    return done;
}

void test("R5: readXlsx lee hojas, cadenas con tildes y entidades, números y formatos", async () => {
    const file = readXlsx(await sampleXlsx());
    assert.deepEqual(
        file.sheets.map((sheet) => sheet.name),
        ["Año ñandú", "Segunda"],
    );
    const rows = file.sheet("Año ñandú").rows;
    assert.deepEqual(rows[0], [
        { value: "Categoría & <más>", format: null },
        { value: "Importe", format: null },
    ]);
    assert.deepEqual(rows[1][0], { value: "Niño", format: null });
    assert.deepEqual(rows[1][1], { value: 1234.56, format: '"$"#,##0.00;-"$"#,##0.00' });
    assert.deepEqual(rows[2][0], { value: "=1+1", format: null });
    assert.equal(rows[2][1] ?? null, null);
    assert.equal(rows[2][2]?.value, 7);
    assert.ok(file.entries.includes("[Content_Types].xml"));
    assert.ok(file.entries.includes("xl/workbook.xml"));
});

void test("R6: readPdfText devuelve el texto por página con tildes e importes", async () => {
    const file = readPdfText(await samplePdf());
    assert.equal(file.pageCount, 2);
    assert.deepEqual(file.pages, [["Año nuevo: ñandú áéíóú ¿Qué? ¡Sí! $1,234.56"], ["Segunda página -7.5%"]]);
    assert.match(file.raw, /^%PDF-/);
    assert.match(file.raw.trimEnd(), /%%EOF$/);
});

void test("R5/R6: los archivos de prueba también pasan unzip -t y pdftotext cuando existen", async (t) => {
    const xlsx = await sampleXlsx();
    const pdf = await samplePdf();
    if (toolAvailable("unzip")) {
        const result = withTempFile(xlsx, "a.xlsx", (path) => spawnSync("unzip", ["-t", path], { encoding: "utf8" }));
        assert.equal(result.status, 0, result.stdout);
        assert.match(result.stdout, /No errors detected/);
    } else {
        t.diagnostic("unzip no disponible: comprobación externa del xlsx omitida");
    }
    if (toolAvailable("pdftotext")) {
        const result = withTempFile(pdf, "a.pdf", (path) => spawnSync("pdftotext", [path, "-"], { encoding: "utf8" }));
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /Año nuevo: ñandú áéíóú ¿Qué\? ¡Sí! \$1,234\.56/);
    } else {
        t.diagnostic("pdftotext no disponible: comprobación externa del PDF omitida");
    }
});
