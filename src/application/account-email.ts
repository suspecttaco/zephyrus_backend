import type { AccountCodePurpose } from "../domain/entities/account-token.js";
import { tryEnqueue } from "./enqueue-best-effort.js";
import type { JobQueue } from "./job-queue.js";
import { log } from "./logging/logger.js";

export const ACCOUNT_EMAIL_JOB = "account-email";

export type AccountCodeEmailKind = `${AccountCodePurpose}_code`;

export type AccountEmailMessage =
    | {
          kind:
              | "verify_email"
              | "reset_password"
              | "password_changed"
              | "google_linked"
              | "google_unlinked"
              | AccountCodeEmailKind;
          userId: string;
      }
    | { kind: "email_changed" | "account_deleted"; userId: string; previousEmail: string };

export type AccountEmailKind = AccountEmailMessage["kind"];

export interface AccountEmailDispatcher {
    // Nunca lanza: un correo que no sale no puede cambiar la respuesta.
    dispatch(message: AccountEmailMessage): Promise<void>;
}

export const noopAccountEmailDispatcher: AccountEmailDispatcher = {
    dispatch: () => Promise.resolve(),
};

export class QueueAccountEmailDispatcher implements AccountEmailDispatcher {
    constructor(
        private readonly queue: JobQueue,
        private readonly enqueueTimeoutMs: number,
    ) {}

    async dispatch(message: AccountEmailMessage): Promise<void> {
        await tryEnqueue(
            this.queue,
            ACCOUNT_EMAIL_JOB,
            { ...message },
            () => {
                log.warn("mail_enqueue_failed", { kind: message.kind });
            },
            this.enqueueTimeoutMs,
            { releaseOnComplete: true },
        );
    }
}
