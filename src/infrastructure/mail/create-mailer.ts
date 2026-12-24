import type { Mailer } from "../../application/mailer.js";
import { GmailMailer } from "./gmail-mailer.js";
import { ConsoleMailer, FileMailer, noneMailer } from "./local-mailers.js";
import type { MailConfig } from "./mail-config.js";

export function createMailer(config: MailConfig): Mailer {
    if (config.gmail) return new GmailMailer(config.gmail);
    if (config.driver === "console") return new ConsoleMailer();
    if (config.driver === "file" && config.outboxDir) return new FileMailer(config.outboxDir);
    return noneMailer;
}
