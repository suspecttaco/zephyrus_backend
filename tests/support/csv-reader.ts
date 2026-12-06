// Lector RFC 4180 mínimo, independiente del generador: es el oráculo de la ida y vuelta.
export function readCsv(bytes: Uint8Array): string[][] {
    let text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    if (text.startsWith("﻿")) text = text.slice(1);
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        if (quoted) {
            if (char === '"' && text[index + 1] === '"') {
                field += '"';
                index += 1;
            } else if (char === '"') {
                quoted = false;
            } else {
                field += char;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === ",") {
            row.push(field);
            field = "";
        } else if (char === "\r" && text[index + 1] === "\n") {
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
            index += 1;
        } else {
            field += char;
        }
        index += 1;
    }
    if (quoted) throw new Error("unterminated quoted field");
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}

export function csvFacts(rows: string[][]): Map<string, string> {
    return new Map(rows.filter((row) => row.length === 2).map((row) => [row[0], row[1]]));
}

// Filas de datos de la tabla cuyo encabezado empieza por `header`, hasta la siguiente fila vacía.
export function csvTable(rows: string[][], header: string): string[][] {
    const start = rows.findIndex((row) => row[0] === header && row.length > 1);
    if (start < 0) throw new Error(`sin tabla ${header}`);
    const out: string[][] = [];
    for (let i = start + 1; i < rows.length && !(rows[i].length === 1 && rows[i][0] === ""); i += 1) out.push(rows[i]);
    return out;
}
