import {
    formatCents,
    formatMonthLabel,
    formatPercent,
    sanitizeText,
} from "../../../application/compute/reports/executive-document.js";
import type { CellKind, CellValue } from "../../../application/compute/reports/executive-document.js";

export function groupThousands(value: number): string {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Texto del PDF: lo no representable en Latin-1 ya viene sustituido por sanitizeText.
export function pdfText(kind: CellKind, value: CellValue, emptyAs = "N/D"): string {
    if (value === null) return kind === "text" || kind === "id" ? "" : emptyAs;
    if (typeof value === "string") return kind === "month" ? formatMonthLabel(value) : sanitizeText(value, "pdf");
    if (kind === "money") return formatCents(value);
    if (kind === "percent") return formatPercent(value);
    if (kind === "integer") return groupThousands(value);
    return String(value);
}
