import { z } from "zod";
import {
    SUPPORT_REASON_MAX_LENGTH,
    SUPPORT_REASON_MIN_LENGTH,
    SupportStatus,
} from "../../domain/entities/support-request.js";
import { RESERVED_EMAIL_DOMAIN } from "../../domain/value-objects/email.js";
import { accountTokenField, loginPassword } from "./auth-schemas.js";
import { emailField, pageShape, uuidField } from "./entity-fields.js";
import { hasForbiddenControl } from "./feedback-schemas.js";

const reasonField = z
    .string()
    .transform((value) => value.replace(/\r\n/g, "\n").trim())
    .pipe(
        z
            .string()
            .min(SUPPORT_REASON_MIN_LENGTH)
            .max(SUPPORT_REASON_MAX_LENGTH)
            .refine((value) => !hasForbiddenControl(value), { params: { reason: "control_characters" } }),
    )
    // La transformación oculta los límites al documento.
    .meta({ minLength: SUPPORT_REASON_MIN_LENGTH, maxLength: SUPPORT_REASON_MAX_LENGTH });

const identityShape = { reason: reasonField, identityVerified: z.literal(true) };

export const supportPasswordLinkSchema = z.strictObject(identityShape);

export const supportEmailChangeSchema = z.strictObject({
    newEmail: emailField
        .refine((value) => !value.endsWith(`@${RESERVED_EMAIL_DOMAIN}`), {
            params: { reason: "reserved_domain" },
        })
        .meta({ format: "email" }),
    ...identityShape,
    currentPassword: loginPassword.optional(),
});

export const emailChangeTokenSchema = z.strictObject({ token: accountTokenField });

export const supportListQuerySchema = z.strictObject({
    ...pageShape,
    usuarioId: uuidField.optional(),
    estado: z.enum(SupportStatus).optional(),
});
