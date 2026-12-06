import { sanitizeText } from "../../../application/compute/reports/executive-document.js";
import type {
    Block,
    CellKind,
    CellValue,
    ExecutiveDocument,
} from "../../../application/compute/reports/executive-document.js";

const MONEY_FORMAT = '"$"#,##0.00;-"$"#,##0.00';
const PERCENT_FORMAT = '0.00"%"';
const INTEGER_FORMAT = "#,##0";
const FACT_LABEL_WIDTH = 34;
const FACT_VALUE_WIDTH = 26;

type Cell = null | { value: string | number; type: StringConstructor | NumberConstructor; [style: string]: unknown };

function text(value: string, style: Record<string, unknown> = {}): Cell {
    const clean = sanitizeText(value, "xlsx");
    return clean === "" ? null : { value: clean, type: String, ...style };
}

// Las cadenas siempre llevan type String: nunca se interpretan como fórmulas aunque empiecen por = + - @.
function cell(kind: CellKind, value: CellValue, style: Record<string, unknown> = {}): Cell {
    if (value === null) return null;
    if (typeof value === "string") return text(value, style);
    const format = kind === "money" ? MONEY_FORMAT : kind === "percent" ? PERCENT_FORMAT : INTEGER_FORMAT;
    const number = kind === "money" ? value / 100 : value;
    return { value: number, type: Number, format, align: "right", ...style };
}

const BOLD = { fontWeight: "bold" } as const;

function blockRows(block: Block): Cell[][] {
    switch (block.type) {
        case "note":
            return [[text(block.text, { fontStyle: "italic" })]];
        case "list":
            return [...(block.title ? [[text(block.title, BOLD)]] : []), ...block.items.map((item) => [text(item)])];
        case "facts":
            return [
                ...(block.title ? [[text(block.title, BOLD)]] : []),
                ...block.rows.map((row) => [text(row.label, BOLD), cell(row.kind, row.value, { align: "left" })]),
            ];
        case "table": {
            const columns = block.columns;
            return [
                ...(block.title ? [[text(block.title, BOLD)]] : []),
                columns.map((column) => text(column.header, { ...BOLD, backgroundColor: "#E7ECF3" })),
                ...block.rows.map((row) => row.map((value, index) => cell(columns[index].kind, value))),
                ...(block.footer ? [block.footer.map((value, index) => cell(columns[index].kind, value, BOLD))] : []),
            ];
        }
    }
}

function columnWidths(blocks: Block[]): { width: number }[] {
    const widths: number[] = [];
    const widen = (index: number, width: number): void => {
        widths[index] = Math.max(widths[index] ?? 0, width);
    };
    for (const block of blocks) {
        if (block.type === "facts") {
            widen(0, FACT_LABEL_WIDTH);
            widen(1, FACT_VALUE_WIDTH);
        } else if (block.type === "table") {
            block.columns.forEach((column, index) => {
                widen(index, column.widthChars);
            });
        }
    }
    return widths.map((width) => ({ width }));
}

export async function renderXlsx(document: ExecutiveDocument): Promise<Uint8Array> {
    // Diferido: los hilos que solo agregan no pagan la carga de la librería.
    const { default: writeXlsxFile } = await import("write-excel-file/universal");
    const sheets = document.sections.map((section) => {
        const blocks = section.blocks.filter((block) => !("only" in block) || block.only !== "pdf");
        const data: Cell[][] = [[text(section.title, { ...BOLD, fontSize: 14 })], []];
        blocks.forEach((block, index) => {
            if (index > 0) data.push([]);
            data.push(...blockRows(block));
        });
        return { sheet: section.sheetName, data, columns: columnWidths(blocks) };
    });
    const blob = await writeXlsxFile(sheets).toBlob();
    return new Uint8Array(await blob.arrayBuffer());
}
