export function sqlStringList(values: readonly string[]): string {
    return values.map((value) => `'${value}'`).join(", ");
}
