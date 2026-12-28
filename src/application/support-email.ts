import type { MailMessage, Mailer } from "./mailer.js";

export type SupportEmailKind =
    | "support_password_link"
    | "support_confirm_email"
    | "support_email_notice"
    | "support_email_applied"
    | "support_email_changed";

export type ComposeSupportEmail = (
    kind: SupportEmailKind,
    values: { link: string | null; maskedEmail: string | null },
) => Omit<MailMessage, "to">;

export interface SupportMail {
    mailer: Mailer;
    compose: ComposeSupportEmail;
    publicUrl: string;
    consumeDailyQuota(): Promise<boolean>;
}
