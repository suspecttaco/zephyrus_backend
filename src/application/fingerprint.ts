import { createHash } from "node:crypto";

// JSON con claves ordenadas: el mismo cuerpo lógico da siempre la misma huella.
export function fingerprintOf(value: unknown): string {
    const canonical = (input: unknown): unknown => {
        if (Array.isArray(input)) return input.map(canonical);
        if (input instanceof Date) return input.toISOString();
        if (input !== null && typeof input === "object") {
            return Object.fromEntries(
                Object.entries(input)
                    .filter(([, item]) => item !== undefined)
                    .sort(([a], [b]) => (a < b ? -1 : 1))
                    .map(([key, item]) => [key, canonical(item)]),
            );
        }
        return input;
    };
    return createHash("sha256")
        .update(JSON.stringify(canonical(value)))
        .digest("hex");
}
