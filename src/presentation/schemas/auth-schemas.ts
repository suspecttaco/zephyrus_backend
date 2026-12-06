import { z } from "zod";

export const PASSWORD_MIN_BYTES = 8;
export const PASSWORD_MAX_BYTES = 72;
const EMAIL_MAX_LENGTH = 254;
const NAME_MAX_LENGTH = 100;

const encoder = new TextEncoder();

function byteLength(value: string): number {
    return encoder.encode(value).length;
}

const emailField = z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH).pipe(z.email());

// Sin transformar ni recortar: los espacios cuentan y la contraseña llega intacta al hasheo.
// El tope de 72 bytes es el de bcrypt, que trunca en silencio por encima.
const registerPassword = z.string().superRefine((value, ctx) => {
    const bytes = byteLength(value);
    if (bytes < PASSWORD_MIN_BYTES) ctx.addIssue({ code: "custom", params: { reason: "password_min_bytes" } });
    if (bytes > PASSWORD_MAX_BYTES) ctx.addIssue({ code: "custom", params: { reason: "password_max_bytes" } });
    if (!/\p{L}/u.test(value)) ctx.addIssue({ code: "custom", params: { reason: "password_letter" } });
    if (!/\d/.test(value)) ctx.addIssue({ code: "custom", params: { reason: "password_digit" } });
});

const loginPassword = z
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

export const logoutSchema = z.strictObject({});

export type RegisterInput = z.output<typeof registerSchema>;
export type LoginInput = z.output<typeof loginSchema>;
