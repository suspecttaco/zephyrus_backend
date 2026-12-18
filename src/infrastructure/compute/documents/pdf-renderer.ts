import { formatDateTime, sanitizeText } from "../../../application/compute/reports/executive-document.js";
import type { Block, Column, ExecutiveDocument } from "../../../application/compute/reports/executive-document.js";
import { pdfText } from "./format.js";

const MARGIN = 50;
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_Y = PAGE_HEIGHT - 36;
const CONTENT_BOTTOM = PAGE_HEIGHT - MARGIN - 8;
const REGULAR = "Helvetica";
const BOLD = "Helvetica-Bold";
const ITALIC = "Helvetica-Oblique";
const CELL_PAD = 3;

type Doc = PDFKit.PDFDocument;

interface Cursor {
    y: number;
}

function ensureSpace(doc: Doc, cursor: Cursor, height: number): boolean {
    if (cursor.y + height <= CONTENT_BOTTOM) return false;
    doc.addPage();
    cursor.y = MARGIN;
    return true;
}

function write(
    doc: Doc,
    text: string,
    font: string,
    size: number,
    x: number,
    y: number,
    width: number,
    align = "left",
) {
    doc.font(font)
        .fontSize(size)
        .text(text, x, y, { width, align: align as "left" | "right" });
}

function heightOf(doc: Doc, text: string, font: string, size: number, width: number): number {
    doc.font(font).fontSize(size);
    return doc.widthOfString(text) <= width ? doc.currentLineHeight() : doc.heightOfString(text, { width });
}

function visibleColumns(columns: Column[]): { column: Column; index: number }[] {
    return columns.flatMap((column, index) => (column.xlsxOnly ? [] : [{ column, index }]));
}

function drawFacts(doc: Doc, cursor: Cursor, block: Extract<Block, { type: "facts" }>): void {
    const labelWidth = CONTENT_WIDTH * 0.52;
    const valueWidth = CONTENT_WIDTH - labelWidth;
    if (block.title) heading(doc, cursor, block.title, 11);
    for (const row of block.rows) {
        const label = sanitizeText(row.label, "pdf");
        const value = pdfText(row.kind, row.value);
        const height =
            Math.max(heightOf(doc, label, BOLD, 9, labelWidth - 6), heightOf(doc, value, REGULAR, 9, valueWidth)) + 4;
        ensureSpace(doc, cursor, height);
        write(doc, label, BOLD, 9, MARGIN, cursor.y, labelWidth - 6);
        write(doc, value, REGULAR, 9, MARGIN + labelWidth, cursor.y, valueWidth);
        cursor.y += height;
    }
    cursor.y += 6;
}

function heading(doc: Doc, cursor: Cursor, title: string, size: number): void {
    ensureSpace(doc, cursor, size + 30);
    write(doc, sanitizeText(title, "pdf"), BOLD, size, MARGIN, cursor.y, CONTENT_WIDTH);
    cursor.y += size + 6;
}

function drawTable(doc: Doc, cursor: Cursor, block: Extract<Block, { type: "table" }>): void {
    const visible = visibleColumns(block.columns);
    const totalChars = visible.reduce((sum, { column }) => sum + column.widthChars, 0);
    const widths = visible.map(({ column }) => (column.widthChars / totalChars) * CONTENT_WIDTH);
    const offsets = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((sum, width) => sum + width, 0));
    const size = visible.length > 6 ? 7.5 : 9;
    if (block.title) heading(doc, cursor, block.title, 11);

    const drawRow = (cells: string[], font: string, aligns: ("left" | "right")[]): void => {
        const height =
            Math.max(...cells.map((cellText, i) => heightOf(doc, cellText, font, size, widths[i] - CELL_PAD * 2))) +
            CELL_PAD * 2;
        if (ensureSpace(doc, cursor, height) && font !== BOLD) drawHeader();
        cells.forEach((cellText, i) => {
            write(
                doc,
                cellText,
                font,
                size,
                offsets[i] + CELL_PAD,
                cursor.y + CELL_PAD,
                widths[i] - CELL_PAD * 2,
                aligns[i],
            );
        });
        cursor.y += height;
    };
    const aligns = visible.map(({ column }) => column.align ?? "left");
    const drawHeader = (): void => {
        drawRow(
            visible.map(({ column }) => sanitizeText(column.header, "pdf")),
            BOLD,
            aligns,
        );
        doc.moveTo(MARGIN, cursor.y)
            .lineTo(MARGIN + CONTENT_WIDTH, cursor.y)
            .lineWidth(0.5)
            .stroke();
    };

    ensureSpace(doc, cursor, 60);
    drawHeader();
    for (const row of block.rows) {
        drawRow(
            visible.map(({ column, index }) => pdfText(column.kind, row[index])),
            REGULAR,
            aligns,
        );
    }
    if (block.footer) {
        const footer = block.footer;
        doc.moveTo(MARGIN, cursor.y)
            .lineTo(MARGIN + CONTENT_WIDTH, cursor.y)
            .lineWidth(0.5)
            .stroke();
        drawRow(
            visible.map(({ column, index }) => pdfText(column.kind, footer[index], "")),
            BOLD,
            aligns,
        );
    }
    cursor.y += 8;
}

function drawBlock(doc: Doc, cursor: Cursor, block: Block): void {
    switch (block.type) {
        case "facts":
            drawFacts(doc, cursor, block);
            return;
        case "table":
            drawTable(doc, cursor, block);
            return;
        case "note": {
            const text = sanitizeText(block.text, "pdf");
            const height = heightOf(doc, text, ITALIC, 9, CONTENT_WIDTH) + 6;
            ensureSpace(doc, cursor, height);
            write(doc, text, ITALIC, 9, MARGIN, cursor.y, CONTENT_WIDTH);
            cursor.y += height + 4;
            return;
        }
        case "list": {
            if (block.title) heading(doc, cursor, block.title, 11);
            for (const item of block.items) {
                const text = `- ${sanitizeText(item, "pdf")}`;
                const height = heightOf(doc, text, REGULAR, 9, CONTENT_WIDTH) + 3;
                ensureSpace(doc, cursor, height);
                write(doc, text, REGULAR, 9, MARGIN, cursor.y, CONTENT_WIDTH);
                cursor.y += height;
            }
            cursor.y += 6;
        }
    }
}

function drawFooters(doc: Doc, generatedAtMs: number, timeZone: string): void {
    const { start, count } = doc.bufferedPageRange();
    const generated = `Generado el ${formatDateTime(generatedAtMs, timeZone)}`;
    for (let page = start; page < start + count; page += 1) {
        doc.switchToPage(page);
        // Escribir dentro del margen inferior abriría una página nueva: se anula mientras se pinta el pie.
        const bottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        write(doc, generated, REGULAR, 8, MARGIN, FOOTER_Y, CONTENT_WIDTH / 2);
        write(
            doc,
            `Página ${String(page - start + 1)} de ${String(count)}`,
            REGULAR,
            8,
            MARGIN + CONTENT_WIDTH / 2,
            FOOTER_Y,
            CONTENT_WIDTH / 2,
            "right",
        );
        doc.page.margins.bottom = bottom;
    }
}

export async function renderPdf(document: ExecutiveDocument): Promise<Uint8Array> {
    // Diferido: los hilos que solo agregan no pagan la carga de la librería.
    const { default: PDFDocument } = await import("pdfkit");
    const doc = new PDFDocument({
        size: "A4",
        margin: MARGIN,
        bufferPages: true,
        info: {
            Title: document.title,
            Subject: "Gastos, presupuesto, analítica y deudas del hogar",
            CreationDate: new Date(document.generatedAtMs),
        },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    const finished = new Promise<void>((resolve, reject) => {
        doc.on("end", resolve);
        doc.on("error", reject);
    });

    const cursor: Cursor = { y: MARGIN };
    write(doc, sanitizeText(document.title, "pdf"), BOLD, 18, MARGIN, cursor.y, CONTENT_WIDTH);
    cursor.y += 28;
    for (const line of document.subtitle) {
        const text = sanitizeText(line, "pdf");
        write(doc, text, REGULAR, 10, MARGIN, cursor.y, CONTENT_WIDTH);
        cursor.y += heightOf(doc, text, REGULAR, 10, CONTENT_WIDTH) + 2;
    }
    cursor.y += 10;
    for (const section of document.sections) {
        heading(doc, cursor, section.title, 14);
        for (const block of section.blocks) {
            if (!("only" in block) || block.only !== "xlsx") drawBlock(doc, cursor, block);
        }
        cursor.y += 10;
    }
    drawFooters(doc, document.generatedAtMs, document.timeZone);
    doc.end();
    await finished;
    return new Uint8Array(Buffer.concat(chunks));
}
