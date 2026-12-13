import { PersistenceError } from "../../domain/errors.js";

// SUM y COUNT de bigint llegan como texto; un valor fuera del rango seguro no se devuelve impreciso.
export function toSafeInteger(raw: string | number | null | undefined): number {
    const value = Number(raw ?? 0);
    if (!Number.isSafeInteger(value)) {
        throw new PersistenceError("aggregated amount is outside the safe integer range");
    }
    return value;
}
