import { DomainValidationError } from "../errors.js";

export const AccountTokenPurpose = {
    VERIFY_EMAIL: "verify_email",
    RESET_PASSWORD: "reset_password",
} as const;

export type AccountTokenPurpose = (typeof AccountTokenPurpose)[keyof typeof AccountTokenPurpose];

export const ACCOUNT_TOKEN_TTL_MS: Readonly<Record<AccountTokenPurpose, number>> = {
    verify_email: 24 * 60 * 60 * 1000,
    reset_password: 30 * 60 * 1000,
};

export interface AccountToken {
    id: string;
    userId: string;
    purpose: AccountTokenPurpose;
    tokenHash: string;
    // Correo al que se envió: un enlace deja de valer si la cuenta cambia de correo.
    email: string;
    createdAt: Date;
    expiresAt: Date;
    usedAt: Date | null;
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;

export function newAccountToken(input: {
    id: string;
    userId: string;
    purpose: AccountTokenPurpose;
    tokenHash: string;
    email: string;
    now: Date;
}): AccountToken {
    if (!HASH_PATTERN.test(input.tokenHash)) throw new DomainValidationError("invalid account token hash");
    const { now, ...rest } = input;
    return {
        ...rest,
        createdAt: now,
        expiresAt: new Date(now.getTime() + ACCOUNT_TOKEN_TTL_MS[input.purpose]),
        usedAt: null,
    };
}
