import { InvalidExpenseError } from "./errors.js";

const FOLIO_PREFIX = "GAS-";
const FOLIO_MIN_DIGITS = 6;

export function assertFolio(folio: number): number {
    if (!Number.isInteger(folio) || folio < 1) {
        throw new InvalidExpenseError("expense folio must be an integer greater than or equal to 1");
    }
    return folio;
}

export function formatFolio(folio: number): string {
    return `${FOLIO_PREFIX}${String(assertFolio(folio)).padStart(FOLIO_MIN_DIGITS, "0")}`;
}
