import { z } from "zod";
import {
    FEEDBACK_APP_VERSION_MAX_LENGTH,
    FEEDBACK_MESSAGE_MAX_LENGTH,
    FEEDBACK_MESSAGE_MIN_LENGTH,
    FEEDBACK_PAGE_MAX_LENGTH,
    FEEDBACK_SCREEN_MAX,
} from "../../domain/entities/feedback.js";
import { FeedbackStatus, FeedbackType } from "../../domain/enums.js";
import { pageShape } from "./entity-fields.js";
import { orderField } from "./search-fields.js";

const PAGE_PATTERN = /^\/[A-Za-z0-9/_.-]*$/;
const APP_VERSION_PATTERN = /^[A-Za-z0-9.+-]+$/;

export function hasForbiddenControl(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code === 0x09 || code === 0x0a) continue;
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
}

// Se normaliza antes de medir: la longitud es la del texto que se guarda.
const messageField = z
    .string()
    .transform((value) => value.replace(/\r\n/g, "\n").trim())
    .pipe(
        z
            .string()
            .min(FEEDBACK_MESSAGE_MIN_LENGTH)
            .max(FEEDBACK_MESSAGE_MAX_LENGTH)
            .refine((value) => !hasForbiddenControl(value), { params: { reason: "control_characters" } }),
    );

const screenField = z.int().min(1).max(FEEDBACK_SCREEN_MAX);

export const sendFeedbackSchema = z.strictObject({
    type: z.enum(FeedbackType),
    message: messageField,
    page: z.string().max(FEEDBACK_PAGE_MAX_LENGTH).regex(PAGE_PATTERN).optional(),
    appVersion: z.string().max(FEEDBACK_APP_VERSION_MAX_LENGTH).regex(APP_VERSION_PATTERN).optional(),
    screenWidth: screenField.optional(),
    screenHeight: screenField.optional(),
});

export const feedbackStatusSchema = z.strictObject({ status: z.enum(FeedbackStatus) });

export const feedbackListQuerySchema = z.strictObject({
    ...pageShape,
    order: orderField.default("desc"),
    estado: z.enum(FeedbackStatus).optional(),
    tipo: z.enum(FeedbackType).optional(),
});
