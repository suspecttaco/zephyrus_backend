import type { ValueTransformer } from "typeorm";
import { DataIntegrityError, PersistenceError } from "../../domain/errors.js";

// pg devuelve bigint como cadena; activar parseInt8 global perdería precisión sin avisar por encima de 2^53.
export const centsTransformer: ValueTransformer = {
    to(value: number | null | undefined): number | null | undefined {
        if (value === null || value === undefined) return value;
        if (!Number.isSafeInteger(value)) {
            throw new DataIntegrityError("amount is not a safe integer number of cents");
        }
        return value;
    },
    from(raw: string | number | null | undefined): number | null {
        if (raw === null || raw === undefined) return null;
        const value = Number(raw);
        if (!Number.isSafeInteger(value)) {
            throw new PersistenceError("stored amount is outside the safe integer range");
        }
        return value;
    },
};

// pg devuelve numeric como cadena; el porcentaje esperado tiene a lo sumo 2 decimales y cabe sin pérdida en un number.
export const percentTransformer: ValueTransformer = {
    to(value: number | null | undefined): number | null | undefined {
        return value;
    },
    from(raw: string | number | null | undefined): number | null {
        if (raw === null || raw === undefined) return null;
        const value = Number(raw);
        if (!Number.isFinite(value)) throw new PersistenceError("stored percentage is not a finite number");
        return Math.round(value * 100) / 100;
    },
};
