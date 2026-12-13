// Los comodines de LIKE se escapan para que `q` sea siempre una subcadena literal.
export function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function containsPattern(text: string): string {
    return `%${escapeLike(text)}%`;
}
