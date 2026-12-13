import { DomainValidationError } from "../domain/errors.js";

export function safeSum(values: readonly number[]): number {
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!Number.isSafeInteger(total)) throw new DomainValidationError("summary totals exceed the safe integer range");
    return total;
}
