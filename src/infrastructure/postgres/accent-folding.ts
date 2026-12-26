import { ACCENT_MARKS_PATTERN } from "../../domain/search-text.js";

// Mismo plegado que stripAccents, para que ambos adaptadores coincidan.
// `expression` se interpola en el SQL: solo admite literales del código, nunca entrada del usuario.
export function foldedSql(expression: string): string {
    return `normalize(regexp_replace(normalize(${expression}, NFD), '${ACCENT_MARKS_PATTERN}', '', 'g'), NFC)`;
}
