import { z } from "zod";
import { ACCOUNT_CODE_PATTERN } from "../../domain/account-code.js";
import { REFRESH_TOKEN_PATTERN } from "../../domain/refresh-token.js";
import { emailField } from "./entity-fields.js";

export const PASSWORD_MIN_BYTES = 8;
export const PASSWORD_MAX_BYTES = 72;
const NAME_MAX_LENGTH = 100;

const encoder = new TextEncoder();

function byteLength(value: string): number {
    return encoder.encode(value).length;
}

// Sin transformar ni recortar: los espacios cuentan y la contraseña llega intacta al hasheo.
// El tope de 72 bytes es el de bcrypt, que trunca en silencio por encima.
const registerPassword = z.string().superRefine((value, ctx) => {
    const bytes = byteLength(value);
    if (bytes < PASSWORD_MIN_BYTES) ctx.addIssue({ code: "custom", params: { reason: "password_min_bytes" } });
    if (bytes > PASSWORD_MAX_BYTES) ctx.addIssue({ code: "custom", params: { reason: "password_max_bytes" } });
    if (!/\p{L}/u.test(value)) ctx.addIssue({ code: "custom", params: { reason: "password_letter" } });
    if (!/\d/.test(value)) ctx.addIssue({ code: "custom", params: { reason: "password_digit" } });
});

export const loginPassword = z
    .string()
    .min(1)
    .refine((value) => byteLength(value) <= PASSWORD_MAX_BYTES, { params: { reason: "password_max_bytes" } });

export const registerSchema = z.strictObject({
    email: emailField,
    password: registerPassword,
    name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
});

export const loginSchema = z.strictObject({
    email: emailField,
    password: loginPassword,
});

export const REFRESH_TRANSPORTS = ["body", "cookie"] as const;
export type RefreshTransport = (typeof REFRESH_TRANSPORTS)[number];

const refreshTransportField = z.enum(REFRESH_TRANSPORTS).optional();

// POST /usuarios reutiliza registerSchema: el transporte del refresh token solo existe en el registro público.
export const registerRequestSchema = registerSchema.extend({ refreshTransport: refreshTransportField });
export const loginRequestSchema = loginSchema.extend({ refreshTransport: refreshTransportField });

export const refreshTokenField = z.string().regex(REFRESH_TOKEN_PATTERN);

export const refreshSchema = z.strictObject({ refreshToken: refreshTokenField.optional() });
export const revokeSchema = refreshSchema;
export const logoutSchema = refreshSchema;

export const accountTokenField = z.string().min(1).max(256);

export const emailVerificationRequestSchema = z.strictObject({});
export const emailConfirmationSchema = z.strictObject({ token: accountTokenField });
export const passwordRecoverySchema = z.strictObject({ email: emailField });
export const passwordResetSchema = z.strictObject({ token: accountTokenField, newPassword: registerPassword });
export const accountCodeField = z.string().regex(ACCOUNT_CODE_PATTERN);

export const googleLinkSchema = z.strictObject({ currentPassword: loginPassword });
export const googleUnlinkSchema = z.strictObject({ currentPassword: loginPassword.optional() });

export const changeCodeSchema = z.strictObject({
    purpose: z.enum(["password", "email", "delete_account"]),
    currentPassword: loginPassword.optional(),
});
export const accountDeletionSchema = z.strictObject({
    currentPassword: loginPassword.optional(),
    code: accountCodeField.optional(),
});
export const changePasswordSchema = z.strictObject({
    currentPassword: loginPassword.optional(),
    newPassword: registerPassword,
    code: accountCodeField.optional(),
    refreshTransport: refreshTransportField,
});

export type RegisterInput = z.output<typeof registerSchema>;
export type LoginInput = z.output<typeof loginSchema>;
export type RegisterRequest = z.output<typeof registerRequestSchema>;
export type LoginRequest = z.output<typeof loginRequestSchema>;
