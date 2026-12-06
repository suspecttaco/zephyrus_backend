import { inflateRawSync, inflateSync } from "node:zlib";

export interface XlsxCell {
    value: string | number;
    format: string | null;
}

export interface XlsxSheet {
    name: string;
    rows: (XlsxCell | null)[][];
}

export interface XlsxFile {
    entries: string[];
    sheets: XlsxSheet[];
    sheet(name: string): XlsxSheet;
}

function unzip(bytes: Uint8Array): Map<string, Buffer> {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = buffer.length - 22;
    while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
    if (eocd < 0) throw new Error("zip: no end of central directory");
    const count = buffer.readUInt16LE(eocd + 10);
    let offset = buffer.readUInt32LE(eocd + 16);
    const files = new Map<string, Buffer>();
    for (let index = 0; index < count; index += 1) {
        if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("zip: bad central directory entry");
        const method = buffer.readUInt16LE(offset + 10);
        const compressed = buffer.readUInt32LE(offset + 20);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const local = buffer.readUInt32LE(offset + 42);
        const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
        const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        const data = buffer.subarray(dataStart, dataStart + compressed);
        files.set(name, method === 0 ? data : inflateRawSync(data));
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return files;
}

function decodeXml(text: string): string {
    return text
        .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function attribute(tag: string, name: string): string | undefined {
    const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
    return match ? decodeXml(match[1]) : undefined;
}

function columnIndex(reference: string): number {
    let index = 0;
    for (const letter of reference.replace(/\d+/g, "")) index = index * 26 + (letter.charCodeAt(0) - 64);
    return index - 1;
}

function sharedStrings(xml: string): string[] {
    return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((item) =>
        [...item[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((part) => decodeXml(part[1])).join(""),
    );
}

function cellFormats(xml: string): (string | null)[] {
    const custom = new Map<number, string>();
    for (const tag of xml.matchAll(/<numFmt\s[^>]*>/g)) {
        custom.set(Number(attribute(tag[0], "numFmtId")), attribute(tag[0], "formatCode") ?? "");
    }
    const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
    return [...cellXfs.matchAll(/<xf\b[^>]*?(?:\/>|>)/g)].map((tag) => {
        const id = Number(attribute(tag[0], "numFmtId") ?? 0);
        return custom.get(id) ?? null;
    });
}

function parseSheet(xml: string, strings: string[], formats: (string | null)[]): XlsxSheet["rows"] {
    const rows: XlsxSheet["rows"] = [];
    for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const index = Number(attribute(row[0], "r")) - 1;
        const cells: (XlsxCell | null)[] = [];
        for (const cell of ((row[1] as string | undefined) ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const tag = `<c${cell[1]}>`;
            const raw = /<v>([\s\S]*?)<\/v>/.exec(cell.at(2) ?? "")?.[1];
            if (raw === undefined) continue;
            const style = attribute(tag, "s");
            const value = attribute(tag, "t") === "s" ? strings[Number(raw)] : Number(raw);
            cells[columnIndex(attribute(tag, "r") ?? "A1")] = {
                value,
                format: style === undefined ? null : (formats[Number(style)] ?? null),
            };
        }
        rows[index] = Array.from(cells, (value) => value);
    }
    return Array.from(rows, (row) => row as (XlsxCell | null)[] | undefined).map((row) => row ?? []);
}

export function readXlsx(bytes: Uint8Array): XlsxFile {
    const files = unzip(bytes);
    const text = (name: string): string => {
        const data = files.get(name);
        if (!data) throw new Error(`xlsx: falta ${name}`);
        return data.toString("utf8");
    };
    const workbook = text("xl/workbook.xml");
    const relationships = new Map(
        [...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\s[^>]*>/g)].map((tag) => [
            attribute(tag[0], "Id") ?? "",
            attribute(tag[0], "Target") ?? "",
        ]),
    );
    const strings = files.has("xl/sharedStrings.xml") ? sharedStrings(text("xl/sharedStrings.xml")) : [];
    const formats = cellFormats(text("xl/styles.xml"));
    const sheets = [...workbook.matchAll(/<sheet\s[^>]*>/g)].map((tag) => {
        const target = relationships.get(attribute(tag[0], "r:id") ?? "") ?? "";
        const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
        return { name: attribute(tag[0], "name") ?? "", rows: parseSheet(text(path), strings, formats) };
    });
    return {
        entries: [...files.keys()],
        sheets,
        sheet(name) {
            const found = sheets.find((sheet) => sheet.name === name);
            if (!found) throw new Error(`xlsx: no hay hoja ${name}`);
            return found;
        },
    };
}

export interface PdfFile {
    pageCount: number;
    pages: string[][];
    lines: string[];
    text: string;
    raw: string;
}

function textOperators(content: string): string[] {
    const lines: string[] = [];
    const decode = (hex: string): string => Buffer.from(hex, "hex").toString("latin1");
    for (const match of content.matchAll(/\[((?:\s*(?:<[0-9a-fA-F]*>|-?[\d.]+))*)\s*\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g)) {
        const hex = match[2] as string | undefined;
        if (hex !== undefined) {
            lines.push(decode(hex));
        } else {
            lines.push([...match[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((part) => decode(part[1])).join(""));
        }
    }
    return lines;
}

export function readPdfText(bytes: Uint8Array): PdfFile {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const raw = buffer.toString("latin1");
    const pages: string[][] = [];
    for (const match of raw.matchAll(/\/Filter\s*\/FlateDecode\s*>>\s*stream\r?\n/g)) {
        const start = match.index + match[0].length;
        const end = raw.indexOf("endstream", start);
        const content = inflateSync(buffer.subarray(start, end)).toString("latin1");
        if (/\bBT\b/.test(content)) pages.push(textOperators(content));
    }
    const lines = pages.flat();
    return {
        pageCount: [...raw.matchAll(/\/Type\s*\/Page\b(?!s)/g)].length,
        pages,
        lines,
        text: lines.join("\n"),
        raw,
    };
}
