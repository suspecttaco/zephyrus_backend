import { DomainValidationError } from "./errors.js";
import { isUuid } from "./identifiers.js";

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
// Interfaz y no alias: un alias recursivo sobre Record es circular.
export interface JsonObject {
    [key: string]: JsonValue;
}

export const MAX_EVENT_STATE_BYTES = 16 * 1024;
const MAX_DEPTH = 8;

export function requiredUuid(value: unknown, label: string): string {
    if (typeof value !== "string" || !isUuid(value)) throw new DomainValidationError(`${label} must be a UUID`);
    return value.toLowerCase();
}

function assertPlainJson(value: unknown, label: string, depth = 0): void {
    if (depth > MAX_DEPTH) throw new DomainValidationError(`${label} is nested too deeply`);
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new DomainValidationError(`${label} contains a non-finite number`);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) assertPlainJson(item, label, depth + 1);
        return;
    }
    if (typeof value === "object") {
        const prototype = Object.getPrototypeOf(value) as unknown;
        if (prototype !== Object.prototype && prototype !== null) {
            throw new DomainValidationError(`${label} must be plain JSON`);
        }
        for (const item of Object.values(value)) assertPlainJson(item, label, depth + 1);
        return;
    }
    throw new DomainValidationError(`${label} must be plain JSON`);
}

export function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const item of Object.values(value)) deepFreeze(item);
    }
    return value;
}

export function jsonState(value: unknown, label: string): JsonObject {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new DomainValidationError(`${label} must be a JSON object`);
    }
    assertPlainJson(value, label);
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > MAX_EVENT_STATE_BYTES) {
        throw new DomainValidationError(`${label} exceeds ${String(MAX_EVENT_STATE_BYTES)} bytes`);
    }
    return deepFreeze(JSON.parse(serialized) as JsonObject);
}

export function optionalJsonState(value: unknown, label: string): JsonObject | null {
    return value === null ? null : jsonState(value, label);
}
