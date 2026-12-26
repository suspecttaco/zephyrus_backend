// La tilde U+0303 queda fuera para que la ñ siga siendo una letra distinta de la n.
// La cadena debe valer como regex de JavaScript y de PostgreSQL.
export const ACCENT_MARKS_PATTERN = "[\\u0300-\\u0302\\u0304-\\u036f]";

const ACCENT_MARKS = new RegExp(ACCENT_MARKS_PATTERN, "g");

export function stripAccents(text: string): string {
    return text.normalize("NFD").replace(ACCENT_MARKS, "").normalize("NFC");
}

export function accentInsensitiveMatcher(query: string): (text: string) => boolean {
    const needle = stripAccents(query).toLowerCase();
    return (text) => needle !== "" && stripAccents(text).toLowerCase().includes(needle);
}
