import { test } from "node:test";
import assert from "node:assert/strict";
import {
    buildExecutiveDocument,
    countExportRows,
    formatCents,
    formatDate,
    formatDateTime,
    formatMonthLabel,
    formatPercent,
    sanitizeText,
} from "../src/application/compute/reports/executive-document.js";
import type { Block, ExecutiveDocument } from "../src/application/compute/reports/executive-document.js";
import { ANA, BETO, EX, emptyData, sampleData } from "./support/export-data.js";

type TableBlock = Extract<Block, { type: "table" }>;

const tables = (document: ExecutiveDocument): TableBlock[] =>
    document.sections.flatMap((section) =>
        section.blocks.filter((block): block is TableBlock => block.type === "table"),
    );

void test("R7: dinero con aritmética entera: cero, negativos, miles y el máximo seguro", () => {
    assert.equal(formatCents(0), "$0.00");
    assert.equal(formatCents(5), "$0.05");
    assert.equal(formatCents(123456), "$1,234.56");
    assert.equal(formatCents(-123456), "-$1,234.56");
    assert.equal(formatCents(100000000), "$1,000,000.00");
    assert.equal(formatCents(Number.MAX_SAFE_INTEGER), "$90,071,992,547,409.91");
    assert.equal(formatCents(-Number.MAX_SAFE_INTEGER), "-$90,071,992,547,409.91");
});

void test("R7: porcentajes con dos decimales y meses abreviados en español", () => {
    assert.equal(formatPercent(12.5), "12.50%");
    assert.equal(formatPercent(0), "0.00%");
    assert.equal(formatPercent(-0), "0.00%");
    assert.equal(formatPercent(-60), "-60.00%");
    assert.equal(formatMonthLabel("2026-11"), "nov 2026");
    assert.equal(formatMonthLabel("2027-01"), "ene 2027");
});

void test("R7: las fechas caen en el día local de America/Mexico_City", () => {
    const lateLocal = Date.parse("2026-12-01T05:30:00Z");
    assert.equal(formatDate(lateLocal, "America/Mexico_City"), "30/11/2026");
    assert.equal(formatDateTime(lateLocal, "America/Mexico_City"), "30/11/2026 23:30");
    assert.equal(formatDate(Date.parse("2026-12-01T06:00:00Z"), "America/Mexico_City"), "01/12/2026");
    assert.equal(formatDateTime(Date.parse("2026-11-25T19:45:00Z"), "America/Mexico_City"), "25/11/2026 13:45");
});

void test("N81 R12: las fechas y el rotulo siguen la zona del usuario (UTC-7)", () => {
    const lateLocal = Date.parse("2026-12-01T06:30:00Z");
    assert.equal(formatDate(lateLocal, "America/Mazatlan"), "30/11/2026");
    assert.equal(formatDateTime(lateLocal, "America/Mazatlan"), "30/11/2026 23:30");
    assert.equal(formatDate(lateLocal, "America/Mexico_City"), "01/12/2026");
    const document = buildExecutiveDocument({ ...sampleData(), timeZone: "America/Mazatlan" });
    assert.equal(document.subtitle[2], "Generado: 25/11/2026 12:45 (America/Mazatlan)");
    assert.equal(document.timeZone, "America/Mazatlan");
});

void test("R2/R7: el encabezado muestra el último día incluido del periodo exclusivo", () => {
    const document = buildExecutiveDocument(sampleData());
    assert.equal(document.title, "Reporte ejecutivo del hogar");
    assert.deepEqual(document.subtitle, [
        "Hogar: Casa Ñandú",
        "Periodo: 01/06/2026 al 30/11/2026",
        "Generado: 25/11/2026 13:45 (America/Mexico_City)",
    ]);
});

void test("R5/R6: hojas en orden y con nombres válidos de Excel", () => {
    const document = buildExecutiveDocument(sampleData());
    assert.deepEqual(
        document.sections.map((section) => section.sheetName),
        ["Resumen", "Balance", "Distribución", "Presupuesto", "Analítica", "Deudas"],
    );
    assert.deepEqual(
        document.sections.map((section) => section.title),
        [
            "Resumen ejecutivo",
            "Balance del hogar",
            "Distribución del gasto",
            "Gasto contra presupuesto",
            "Analítica del gasto",
            "Deudas netas simplificadas",
        ],
    );
    for (const { sheetName } of document.sections) {
        assert.ok(sheetName.length <= 31);
        assert.doesNotMatch(sheetName, /[:\\/?*[\]]/);
    }
});

void test("R5: encabezados de cada tabla según el requisito", () => {
    const headers = tables(buildExecutiveDocument(sampleData())).map((table) =>
        table.columns.filter((column) => !column.xlsxOnly || column.kind === "id").map((column) => column.header),
    );
    assert.deepEqual(headers.slice(0, 7), [
        ["Miembro", "Id de usuario", "Saldo neto", "Situación"],
        ["Categoría", "Gastos", "Total", "% del total"],
        ["Miembro", "Id de usuario", "Pagó", "Le correspondía"],
        ["Categoría", "Desde", "Hasta", "Límite", "Consumido", "Restante", "Desvío", "% usado", "Excedido"],
        ["Categoría", "Gastado"],
        ["Mes", "Completo", "Gastos", "Total", "Promedio por gasto", "Variación %"],
        [
            "Miembro",
            "Id de usuario",
            "Pagó",
            "Le correspondía",
            "Balance",
            "% pagado",
            "% correspondiente",
            "Gastos pagados",
            "Promedio mensual pagado",
        ],
    ]);
    assert.deepEqual(headers[7], ["Miembro", "Id de usuario", "Saldo neto"]);
    assert.deepEqual(headers[8], ["Deudor", "Acreedor", "Monto"]);
});

void test("R5/R6: columnas solo-xlsx: ids y desglose mensual por miembro", () => {
    const document = buildExecutiveDocument(sampleData());
    const comparison = tables(document).find((table) => table.title === "Comparativa por miembro");
    assert.ok(comparison);
    const onlyXlsx = comparison.columns.filter((column) => column.xlsxOnly).map((column) => column.header);
    assert.deepEqual(onlyXlsx, [
        "Id de usuario",
        "Pagó 2026-09",
        "Le correspondía 2026-09",
        "Pagó 2026-10",
        "Le correspondía 2026-10",
        "Pagó 2026-11",
        "Le correspondía 2026-11",
    ]);
    assert.deepEqual(comparison.rows[0].slice(9), [300000, 100000, 0, 0, 50149, 0]);
    for (const table of tables(document)) {
        for (const row of table.rows) assert.equal(row.length, table.columns.length, table.title ?? "");
    }
});

void test("R7: etiquetas de miembros con nombre, sin correo, y Ex miembro con 8 caracteres del id", () => {
    const document = buildExecutiveDocument(sampleData());
    const balance = tables(document)[0];
    assert.deepEqual(
        balance.rows.map((row) => [row[0], row[1], row[2], row[3]]),
        [
            ["Ana Pérez", ANA, 250000, "Le deben"],
            ["Beto Núñez", BETO, -250000, "Debe"],
            [`Ex miembro (${EX.slice(0, 8)})`, EX, 0, "Saldado"],
        ],
    );
    assert.equal(`Ex miembro (${EX.slice(0, 8)})`, "Ex miembro (33333333)");
    assert.doesNotMatch(JSON.stringify(document), /@/);
});

void test("R5/R7: presupuesto con fechas locales, Sí/No y fila de totales; null queda como celda vacía", () => {
    const budget = tables(buildExecutiveDocument(sampleData())).find(
        (table) => table.title === "Presupuestos del periodo",
    );
    assert.ok(budget);
    assert.deepEqual(budget.rows[0], [
        "Comida",
        "01/11/2026",
        "30/11/2026",
        300000,
        350000,
        -50000,
        50000,
        116.67,
        "Sí",
    ]);
    assert.deepEqual(budget.footer, ["Total", null, null, 300000, 350000, null, 50000, 116.67, null]);
    const series = tables(buildExecutiveDocument(sampleData())).find((table) => table.title === "Serie mensual");
    assert.ok(series);
    assert.deepEqual(series.rows[0], ["2026-09", "Sí", 1, 300000, 300000, null]);
    assert.equal(series.rows[2][1], "No");
});

void test("R5: el resumen declara la tendencia en texto y los importes como centavos", () => {
    const document = buildExecutiveDocument(sampleData());
    const facts = document.sections[0].blocks.find((block) => block.type === "facts");
    if (facts?.type !== "facts") throw new Error("facts block expected");
    const byLabel = new Map(facts.rows.map((row) => [row.label, row]));
    assert.equal(byLabel.get("Hogar")?.value, "Casa Ñandú");
    assert.equal(byLabel.get("Gasto total")?.value, 470149);
    assert.equal(byLabel.get("Gasto total")?.kind, "money");
    assert.equal(byLabel.get("Tendencia")?.value, "Datos insuficientes (se requieren 3 meses completos)");
    assert.equal(byLabel.get("Presupuesto: % usado")?.value, 116.67);
    assert.equal(byLabel.get("Mes más alto")?.value, "2026-09");
    assert.equal(byLabel.get("Pagos para saldar")?.value, 1);
});

void test("R6: las deudas van como lista en el PDF y como tabla en el xlsx; saldado, nota", () => {
    const debts = buildExecutiveDocument(sampleData()).sections[5];
    const list = debts.blocks.find((block) => block.type === "list");
    assert.deepEqual(list, {
        type: "list",
        title: "Pagos mínimos para saldar",
        only: "pdf",
        items: ["Beto Núñez paga $2,500.00 a Ana Pérez"],
    });
    const edges = debts.blocks.find((block) => block.type === "table" && block.title === "Pagos mínimos para saldar");
    assert.equal(edges?.type === "table" && edges.only, "xlsx");
    const settled = buildExecutiveDocument(emptyData()).sections[5];
    assert.deepEqual(
        settled.blocks.filter((block) => block.type === "note"),
        [{ type: "note", text: "Hogar saldado" }],
    );
    assert.equal(
        settled.blocks.some((block) => block.type === "list"),
        false,
    );
});

void test("R1: un hogar vacío produce las seis hojas con tablas vacías y la nota Sin datos en el periodo", () => {
    const document = buildExecutiveDocument(emptyData());
    assert.equal(document.sections.length, 6);
    assert.deepEqual(document.sections[0].blocks[0], { type: "note", text: "Sin datos en el periodo" });
    for (const table of tables(document)) assert.deepEqual(table.rows, []);
    assert.equal(countExportRows(emptyData()), 0);
    const populated = buildExecutiveDocument(sampleData());
    assert.equal(
        populated.sections[0].blocks.some((block) => block.type === "note"),
        false,
    );
});

void test("R9: countExportRows es la suma de las filas de las tablas del documento", () => {
    const data = sampleData();
    const document = buildExecutiveDocument(data);
    const rows = tables(document).reduce((sum, table) => sum + table.rows.length, 0);
    assert.equal(countExportRows(data), rows);
    assert.equal(rows, 3 + 2 + 2 + 1 + 1 + 3 + 2 + 2 + 1);
});

void test("R7: sanitizeText quita controles y NUL; en pdf sustituye lo no Latin-1 y conserva el español", () => {
    assert.equal(sanitizeText("a\u0000b\u0007c\td\ne\u0085f\u007Fg", "xlsx"), "abcdefg");
    assert.equal(sanitizeText("日本 😀 € “x”", "xlsx"), "日本 😀 € “x”");
    assert.equal(sanitizeText("日本 😀 € “x”", "pdf"), "?? ? ? ?x?");
    assert.equal(sanitizeText("ñ áéíóú ¿ ¡ Ñ ü", "pdf"), "ñ áéíóú ¿ ¡ Ñ ü");
    assert.equal(sanitizeText("a\uD800b", "xlsx"), "ab");
});

void test("R7: nombres de hoja y de miembros no se alteran en el modelo (el saneo es del generador)", () => {
    const data = sampleData();
    data.memberNames[0] = { userId: ANA, name: "=HYPERLINK(1)" };
    const balance = tables(buildExecutiveDocument(data))[0];
    assert.equal(balance.rows[0][0], "=HYPERLINK(1)");
});
