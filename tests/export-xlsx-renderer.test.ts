import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import { createDocumentRenderers } from "../src/infrastructure/compute/documents/index.js";
import { ANA, BETO, EX, bigData, emptyData, sampleData } from "./support/export-data.js";
import { readXlsx } from "./support/export-readers.js";
import type { XlsxFile, XlsxSheet } from "./support/export-readers.js";

const renderers = createDocumentRenderers();
const MONEY = '"$"#,##0.00;-"$"#,##0.00';

async function render(data = sampleData()): Promise<{ bytes: Uint8Array; file: XlsxFile }> {
    const bytes = await renderers.xlsx(buildExecutiveDocument(data));
    return { bytes, file: readXlsx(bytes) };
}

const values = (sheet: XlsxSheet): (string | number | null)[][] =>
    sheet.rows.map((row) => row.map((cell) => cell?.value ?? null));

function rowStarting(sheet: XlsxSheet, label: string): (string | number | null)[] {
    const found = values(sheet).find((row) => row[0] === label);
    assert.ok(found, `${sheet.name}: no hay fila ${label}`);
    return found;
}

void test("R1: firma PK, tipos de contenido y libro con las hojas en orden", async () => {
    const { bytes, file } = await render();
    assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    assert.ok(file.entries.includes("[Content_Types].xml"));
    assert.ok(file.entries.includes("xl/workbook.xml"));
    assert.deepEqual(
        file.sheets.map((sheet) => sheet.name),
        ["Resumen", "Balance", "Distribución", "Presupuesto", "Analítica", "Deudas"],
    );
});

void test("R5: sin docProps ni autor en el paquete", async () => {
    const { file, bytes } = await render();
    assert.deepEqual(
        file.entries.filter((name) => name.startsWith("docProps")),
        [],
    );
    assert.doesNotMatch(Buffer.from(bytes).toString("latin1"), /creator|lastModifiedBy/i);
});

void test("R5/R7: importes como número con formato de moneda; centavos exactos", async () => {
    const { file } = await render();
    const balance = file.sheet("Balance");
    const ana = balance.rows.find((row) => row.some((cell) => cell?.value === ANA));
    assert.ok(ana);
    const net = ana[2];
    assert.equal(net?.format, MONEY);
    assert.equal(typeof net.value, "number");
    assert.equal(Math.round(Number(net.value) * 100), 250000);
    const summary = file.sheet("Resumen");
    const total = rowStarting(summary, "Gasto total");
    assert.equal(Math.round(Number(total[1]) * 100), 470149);
    assert.equal(summary.rows.find((row) => row[0]?.value === "Gasto total")?.[1]?.format, MONEY);
    const budget = file.sheet("Presupuesto");
    const row = rowStarting(budget, "Comida");
    assert.deepEqual(
        row.slice(3, 7).map((value) => Math.round(Number(value) * 100)),
        [300000, 350000, -50000, 50000],
    );
});

void test("R5/R7: porcentajes con formato 0.00%, enteros con formato y null como celda vacía", async () => {
    const { file } = await render();
    const distribution = file.sheet("Distribución");
    const comida = distribution.rows.find((row) => row[0]?.value === "Comida");
    assert.equal(comida?.[3]?.value, 85.08);
    assert.equal(comida[3]?.format, '0.00"%"');
    assert.equal(comida[1]?.value, 3);
    assert.equal(comida[1]?.format, "#,##0");
    const series = file.sheet("Analítica").rows.find((row) => row[0]?.value === "2026-09");
    assert.ok(series);
    assert.deepEqual(
        series.map((cell) => cell?.value ?? null),
        ["2026-09", "Sí", 1, 3000, 3000],
    );
    assert.equal(series[5] ?? null, null);
    const summary = file.sheet("Resumen");
    assert.equal(rowStarting(summary, "Presupuesto: % usado")[1], 116.67);
});

void test("R5: cada hoja tiene los encabezados de R5 y las columnas mensuales por miembro", async () => {
    const { file } = await render();
    assert.deepEqual(rowStarting(file.sheet("Balance"), "Miembro"), [
        "Miembro",
        "Id de usuario",
        "Saldo neto",
        "Situación",
    ]);
    assert.deepEqual(rowStarting(file.sheet("Deudas"), "Deudor"), ["Deudor", "Acreedor", "Monto"]);
    const header = rowStarting(file.sheet("Analítica"), "Miembro");
    assert.equal(header.length, 9 + 6);
    assert.deepEqual(header.slice(9), [
        "Pagó 2026-09",
        "Le correspondía 2026-09",
        "Pagó 2026-10",
        "Le correspondía 2026-10",
        "Pagó 2026-11",
        "Le correspondía 2026-11",
    ]);
    const member = values(file.sheet("Analítica")).find((row) => row[1] === ANA);
    assert.deepEqual(
        member?.slice(9).map((value) => Math.round(Number(value) * 100)),
        [300000, 100000, 0, 0, 50149, 0],
    );
});

void test("R5/R7: miembros por nombre con id aparte y Ex miembro para quien ya no está", async () => {
    const { file } = await render();
    const rows = values(file.sheet("Balance"));
    assert.ok(rows.some((row) => row[0] === "Ana Pérez" && row[1] === ANA && row[3] === "Le deben"));
    assert.ok(rows.some((row) => row[0] === "Beto Núñez" && row[1] === BETO && row[3] === "Debe"));
    assert.ok(rows.some((row) => row[0] === `Ex miembro (${EX.slice(0, 8)})` && row[1] === EX && row[3] === "Saldado"));
});

void test("R7: cadenas con = + - @ se leen como texto y Unicode se conserva", async () => {
    const data = sampleData();
    data.group.name = "日本 😀 Casa";
    data.memberNames[0] = { userId: ANA, name: '=HYPERLINK("x")' };
    data.memberNames[1] = { userId: BETO, name: "@SUM(1)" };
    data.distribution.byCategory[0].categoryName = "+cmd";
    data.distribution.byCategory[1].categoryName = "-1+1";
    const { file, bytes } = await render(data);
    const xml = Buffer.from(bytes).toString("latin1");
    assert.doesNotMatch(xml, /<f>/);
    const balance = values(file.sheet("Balance"));
    assert.ok(balance.some((row) => row[0] === '=HYPERLINK("x")' && row[1] === ANA));
    assert.ok(balance.some((row) => row[0] === "@SUM(1)"));
    const categories = values(file.sheet("Distribución")).map((row) => row[0]);
    assert.ok(categories.includes("+cmd") && categories.includes("-1+1"));
    assert.equal(rowStarting(file.sheet("Resumen"), "Hogar")[1], "日本 😀 Casa");
});

void test("R7: los caracteres de control y NUL se eliminan antes de escribir el XML", async () => {
    const data = sampleData();
    data.memberNames[0] = { userId: ANA, name: "A\u0000na\u0007\tPé\nrez" };
    const { file } = await render(data);
    assert.ok(values(file.sheet("Balance")).some((row) => row[0] === "AnaPérez" && row[1] === ANA));
});

void test("R1: un hogar vacío produce las seis hojas con la nota Sin datos en el periodo", async () => {
    const { file } = await render(emptyData());
    assert.equal(file.sheets.length, 6);
    assert.ok(values(file.sheet("Resumen")).some((row) => row[0] === "Sin datos en el periodo"));
    assert.ok(values(file.sheet("Deudas")).some((row) => row[0] === "Hogar saldado"));
    assert.equal(rowStarting(file.sheet("Resumen"), "Gasto total")[1], 0);
});

void test("R9: 5 000 filas de tabla se escriben completas", async () => {
    const { file, bytes } = await render(bigData(5000));
    const rows = values(file.sheet("Distribución")).filter((row) => String(row[0]).startsWith("Categoría "));
    assert.equal(rows.filter((row) => /^Categoría \d+$/.test(String(row[0]))).length, 5000);
    assert.ok(bytes.length < 5 * 1024 * 1024);
});
