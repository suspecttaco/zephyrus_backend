import { DomainValidationError } from "./errors.js";

export function requiredText(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed) {
        throw new DomainValidationError(`${label} is required`);
    }
    return trimmed;
}

export function optionalText(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === "" ? null : trimmed;
}

export function validDate(value: Date, label: string): Date {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        throw new DomainValidationError(`${label} must be a valid date`);
    }
    return value;
}

export function latest(createdAt: Date): Date {
    const now = new Date();
    return now.getTime() < createdAt.getTime() ? createdAt : now;
}

export function validDeletionTime(at: Date, createdAt: Date, deletedAt: Date | null): Date {
    validDate(at, "deletion time");
    if (deletedAt !== null) {
        throw new DomainValidationError("entity is already deleted");
    }
    if (at.getTime() < createdAt.getTime()) {
        throw new DomainValidationError("deletion time cannot precede creation");
    }
    return at;
}

export function assertActive(deletedAt: Date | null): void {
    if (deletedAt !== null) {
        throw new DomainValidationError("a deleted entity cannot be modified");
    }
}
