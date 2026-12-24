import { randomUUID } from "node:crypto";
import { newAccountToken } from "../../../domain/entities/account-token.js";
import type { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import type { User } from "../../../domain/entities/user.js";
import { generateRefreshToken as generateAccountToken, hashRefreshToken } from "../../../domain/refresh-token.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailKind, AccountEmailMessage } from "../../account-email.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import { ack, nack } from "../../job-queue.js";
import type { JobContext, JobHandler, JobResult } from "../../job-queue.js";
import { log } from "../../logging/logger.js";
import { MailRejectedError } from "../../mailer.js";
import type { MailMessage, Mailer } from "../../mailer.js";

const PURGE_LIMIT = 50;

const LINK_PATHS: Readonly<Record<AccountTokenPurpose, string>> = {
    verify_email: "/verificar-correo",
    reset_password: "/restablecer-contrasena",
};

export type ComposeAccountEmail = (kind: AccountEmailKind, link: string | null) => Omit<MailMessage, "to">;

export interface AccountEmailHandlerDependencies {
    users: Pick<IUserRepository, "findById">;
    accountTokens: IAccountTokenRepository;
    mailer: Mailer;
    throttle: AccountEmailThrottle;
    compose: ComposeAccountEmail;
    publicUrl: string;
    dailyCap: number;
    now?: () => Date;
}

export function createAccountEmailHandler(deps: AccountEmailHandlerDependencies): JobHandler {
    const now = deps.now ?? (() => new Date());

    const linkFor = async (user: User, purpose: AccountTokenPurpose): Promise<string> => {
        const at = now();
        await deps.accountTokens.deleteExpired(at, PURGE_LIMIT);
        const token = generateAccountToken();
        await deps.accountTokens.insert(
            newAccountToken({
                id: randomUUID(),
                userId: user.id,
                purpose,
                tokenHash: hashRefreshToken(token),
                email: user.email.toString(),
                now: at,
            }),
        );
        return `${deps.publicUrl}${LINK_PATHS[purpose]}#token=${token}`;
    };

    const deliver = async (job: JobContext, message: AccountEmailMessage): Promise<JobResult> => {
        if (deps.mailer.driver === "none") return ack();
        const user = await deps.users.findById(message.userId);
        if (!user || (message.kind === "verify_email" && user.emailVerifiedAt)) return ack();
        if (!(await deps.throttle.consumeDailyQuota(deps.dailyCap))) {
            log.error("mail_daily_cap_reached", { kind: message.kind });
            return ack();
        }
        const link =
            message.kind === "verify_email" || message.kind === "reset_password"
                ? await linkFor(user, message.kind)
                : null;
        const to = message.kind === "email_changed" ? message.previousEmail : user.email.toString();
        try {
            await deps.mailer.send({ to, ...deps.compose(message.kind, link) });
        } catch (error) {
            const retry = !(error instanceof MailRejectedError);
            const fields = { kind: message.kind, attempt: job.attempt };
            if (retry && job.attempt < job.maxAttempts) log.warn("mail_send_failed", fields);
            else log.error("mail_send_failed", fields);
            return nack(retry ? "mail_unavailable" : "mail_rejected", { retry });
        }
        return ack();
    };

    return async (job) => {
        const message = parseMessage(job.data);
        if (!message) return nack("invalid_account_email_job", { retry: false });
        return deliver(job, message);
    };
}

function parseMessage(data: JobContext["data"]): AccountEmailMessage | null {
    const { kind, userId, previousEmail } = data;
    if (typeof userId !== "string") return null;
    if (kind === "verify_email" || kind === "reset_password" || kind === "password_changed") return { kind, userId };
    if (kind === "email_changed" && typeof previousEmail === "string") return { kind, userId, previousEmail };
    return null;
}
