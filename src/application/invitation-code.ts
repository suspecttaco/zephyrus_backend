import { createHash, randomBytes } from "node:crypto";

// Sin I, L, O ni U: al dictarlo o copiarlo a mano no se confunden.
export const INVITATION_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;
const CANONICAL = new RegExp(`^[${INVITATION_CODE_ALPHABET}]{${String(CODE_LENGTH)}}$`);

export function generateInvitationCode(): string {
    // 256 es múltiplo de 32: quedarse con 5 bits no sesga.
    return Array.from(randomBytes(CODE_LENGTH), (byte) => INVITATION_CODE_ALPHABET[byte & 31]).join("");
}

export function formatInvitationCode(code: string): string {
    return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}

export function normalizeInvitationCode(input: string): string | null {
    const code = input.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
    return CANONICAL.test(code) ? code : null;
}

export function hashInvitationCode(code: string): string {
    return createHash("sha256").update(code).digest("hex");
}
