import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { AccountCodePurpose } from "./entities/account-token.js";

export const ACCOUNT_CODE_PATTERN = /^\d{6}$/;
export const MAX_CODE_ATTEMPTS = 5;

export interface AccountCodeBinding {
    id: string;
    userId: string;
    purpose: AccountCodePurpose;
}

export function generateAccountCode(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function deriveAccountCodeKey(secret: Uint8Array): Buffer {
    return createHmac("sha256", secret).update("zephyrus:account-code:v1").digest();
}

// Con clave: un resumen simple de seis dígitos se adivina en segundos si se filtra la base.
export function hashAccountCode(key: Buffer, binding: AccountCodeBinding, code: string): string {
    const { id, userId, purpose } = binding;
    return createHmac("sha256", key).update([id, userId, purpose, code].join("\0")).digest("hex");
}

export function matchesAccountCode(expectedHash: string, actualHash: string): boolean {
    const expected = Buffer.from(expectedHash, "hex");
    const actual = Buffer.from(actualHash, "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
