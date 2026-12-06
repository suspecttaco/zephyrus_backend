import { sanitizeText } from "./executive-document.js";
import type { Block, CellKind, CellValue, ExecutiveDocument } from "./executive-document.js";

const BOM = "﻿";
const EOL = "\r\n";
const FORMULA_TRIGGER = /^\s*[=+\-@]|^[\t\r]/;
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

export function formatPesos(cents: number): string {
    const absolute = Math.abs(cents);
    const sign = cents < 0 ? "-" : "";
    return `${sign}${String(Math.trunc(absolute / 100))}.${String(absolute % 100).padStart(2, "0")}`;
}

function formatPercentValue(value: number): string {
    const text = value.toFixed(2);
    return text === "-0.00" ? "0.00" : text;
}

// El apóstrofo hace que la hoja de cálculo lea como texto lo que de otro modo evaluaría como fórmula.
export function csvField(value: string): string {
    const clean = sanitizeText(value, "csv");
    const guarded = FORMULA_TRIGGER.test(clean) ? `'${clean}` : clean;
    return NEEDS_QUOTES.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

function cell(value: CellValue, kind: CellKind): string {
    if (value === null) return "";
    if (typeof value === "string") return csvField(value);
    if (kind === "money") return formatPesos(value);
    if (kind === "percent") return formatPercentValue(value);
    return String(value);
}

function line(fields: string[]): string {
    return fields.join(",") + EOL;
}

function renderBlock(block: Block): string[] {
    const rows: string[] = [];
    if (block.type !== "note" && block.title) rows.push(line([csvField(block.title)]));
    if (block.type === "facts") {
        for (const fact of block.rows) rows.push(line([csvField(fact.label), cell(fact.value, fact.kind)]));
    } else if (block.type === "table") {
        rows.push(line(block.columns.map((column) => csvField(column.header))));
        const toLine = (values: CellValue[]): string =>
            line(values.map((value, index) => cell(value, block.columns[index]?.kind ?? "text")));
        for (const row of block.rows) rows.push(toLine(row));
        if (block.footer) rows.push(toLine(block.footer));
    } else if (block.type === "list") {
        for (const item of block.items) rows.push(line([csvField(item)]));
    } else {
        rows.push(line([csvField(block.text)]));
    }
    return rows;
}

export function renderCsv(document: ExecutiveDocument): Uint8Array {
    const out: string[] = [line([csvField(document.title)])];
    for (const text of document.subtitle) out.push(line([csvField(text)]));
    for (const section of document.sections) {
        out.push(EOL, line([csvField(section.title)]));
        const blocks = section.blocks.filter((block) => !("only" in block) || block.only !== "pdf");
        blocks.forEach((block, index) => {
            if (index > 0) out.push(EOL);
            out.push(...renderBlock(block));
        });
    }
    return new TextEncoder().encode(BOM + out.join(""));
}
