import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { csvField, formatPesos, renderCsv } from "../src/application/compute/reports/csv-renderer.js";
import { buildExecutiveDocument, sanitizeText } from "../src/application/compute/reports/executive-document.js";
import type { ExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import { csvFacts, csvTable, readCsv } from "./support/csv-reader.js";
import { emptyData, sampleData } from "./support/export-data.js";

function tinyDocument(overrides: Partial<ExecutiveDocument["sections"][number]> = {}): ExecutiveDocument {
    return {
        title: "T",
        generatedAtMs: 0,
        timeZone: "America/Mexico_City",
        subtitle: [],
        sections: [{ sheetName: "S", title: "Seccion", blocks: [], ...overrides }],
    };
}

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

void test("R5: formatPesos usa enteros, dos decimales y nunca -0", () => {
    const cases: [number, string][] = [
        [0, "0.00"],
        [1, "0.01"],
        [99, "0.99"],
        [100, "1.00"],
        [-1, "-0.01"],
        [-150, "-1.50"],
        [123456, "1234.56"],
        [-123456, "-1234.56"],
        [Number.MAX_SAFE_INTEGER, "90071992547409.91"],
    ];
    for (const [cents, expected] of cases) assert.equal(formatPesos(cents), expected);
    assert.equal(formatPesos(-0), "0.00");
});

void test("R2/R5: BOM, filas con CRLF y coma; porcentajes, nulos, conteos y meses", () => {
    const document = tinyDocument({
        blocks: [
            {
                type: "facts",
                rows: [
                    { label: "Pct", value: 12.5, kind: "percent" },
                    { label: "Neg", value: -0.001, kind: "percent" },
                    { label: "Nulo", value: null, kind: "money" },
                    { label: "Cuenta", value: 7, kind: "integer" },
                    { label: "Mes", value: "2026-11", kind: "month" },
                    { label: "Dinero", value: -123456, kind: "money" },
                ],
            },
        ],
    });
    const bytes = renderCsv(document);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const body = text(bytes).slice(1);
    assert.ok(body.endsWith("\r\n"));
    assert.equal(body.replaceAll("\r\n", "").includes("\n"), false);
    assert.equal(
        body,
        "T\r\n\r\nSeccion\r\nPct,12.50\r\nNeg,0.00\r\nNulo,\r\nCuenta,7\r\nMes,2026-11\r\nDinero,-1234.56\r\n",
    );
});

void test("R6: escapado RFC 4180 de coma, comillas, saltos y espacios en los bordes", () => {
    assert.equal(csvField("simple"), "simple");
    assert.equal(csvField("a,b"), '"a,b"');
    assert.equal(csvField('di "x"'), '"di ""x"""');
    assert.equal(csvField("l1\nl2"), '"l1\nl2"');
    assert.equal(csvField("l1\r\nl2"), '"l1\r\nl2"');
    assert.equal(csvField(" inicio"), '" inicio"');
    assert.equal(csvField("fin "), '"fin "');
});

void test("R6: la guarda de fórmulas antepone apóstrofo a texto, no a importes numéricos", () => {
    for (const hostile of ["=1+1", "+1", "-2", "@SUM(A1)", " =x", "\t=x", "\r=x", "\tabc"]) {
        const field = csvField(hostile);
        assert.ok(field.replace(/^"/, "").startsWith("'"), JSON.stringify(hostile));
    }
    assert.equal(csvField("normal"), "normal");
    assert.equal(csvField("a=b"), "a=b");
    const bytes = renderCsv(
        tinyDocument({ blocks: [{ type: "facts", rows: [{ label: "Saldo", value: -123456, kind: "money" }] }] }),
    );
    assert.ok(text(bytes).includes("Saldo,-1234.56\r\n"));
});

void test("R6: ida y vuelta con nombres hostiles: una fila por registro y sin celdas peligrosas", () => {
    const hostile = ['=HYPERLINK("http://x","y")', "+1+1", "-2", "@SUM(A1)", '"quoted"', "a,b", "linea1\nlinea2"];
    const document = tinyDocument({
        blocks: [
            {
                type: "table",
                columns: [
                    { header: "Nombre", kind: "text", widthChars: 10 },
                    { header: "Monto", kind: "money", widthChars: 10 },
                ],
                rows: hostile.map((name, index) => [name, (index + 1) * 100]),
            },
            { type: "list", items: hostile },
        ],
    });
    const rows = readCsv(renderCsv(document));
    const table = csvTable(rows, "Nombre");
    assert.equal(table.length, hostile.length);
    hostile.forEach((name, index) => {
        const expected = /^[=+\-@]/.test(name) ? `'${name}` : name;
        assert.deepEqual(table[index], [expected, `${String(index + 1)}.00`]);
    });
    for (const row of rows) for (const cell of row) assert.equal(/^[=+@]/.test(cell), false, cell);
    const listed = rows.slice(rows.findIndex((row) => row[0] === "-2" || row[0] === "'-2") + 1);
    assert.ok(listed.length > 0);
});

void test("R6: sanitizeText csv conserva tab, salto y retorno y quita el resto de controles", () => {
    assert.equal(sanitizeText("a\tb\nc\rd\u0000e\u0007f‮", "csv"), "a\tb\nc\rde\u0007f‮".replace("\u0007", ""));
    assert.equal(sanitizeText("a\tb", "xlsx"), "ab");
});

void test("R5: el CSV de un documento tiene una fila por dato, omite lo solo-PDF y conserva Id y columnas xlsx", () => {
    const document = buildExecutiveDocument(sampleData());
    const rows = readCsv(renderCsv(document));
    assert.equal(rows[0][0], document.title);
    for (const section of document.sections) {
        assert.ok(
            rows.some((row) => row.length === 1 && row[0] === section.title),
            section.title,
        );
    }
    const facts = csvFacts(rows);
    assert.equal(facts.get("Gasto total"), "4701.49");
    assert.ok(rows.some((row) => row.includes("Id de usuario")));
    assert.ok(rows.some((row) => row[0] === "Ex miembro (33333333)"));
    const pdfOnly = tinyDocument({
        blocks: [
            { type: "note", text: "visible" },
            { type: "list", items: ["solo pdf"], only: "pdf" },
            { type: "list", items: ["solo xlsx"], only: "xlsx" },
        ],
    });
    const body = text(renderCsv(pdfOnly));
    assert.ok(body.includes("visible") && body.includes("solo xlsx") && !body.includes("solo pdf"));
});

void test("R5: un hogar vacio produce un CSV valido con la nota de sin datos", () => {
    const rows = readCsv(renderCsv(buildExecutiveDocument(emptyData())));
    assert.ok(rows.some((row) => row.length === 1 && row[0] === "Sin datos en el periodo"));
});

void test("R7: el generador no importa modulos de Node ni paquetes", () => {
    const source = readFileSync(new URL("../src/application/compute/reports/csv-renderer.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    assert.ok(
        imports.every((name) => name.startsWith("./")),
        imports.join(","),
    );
    assert.equal(/node:|require\(/.test(source), false);
});
