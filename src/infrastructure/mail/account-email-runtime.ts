import { AccountEmailThrottle } from "../../application/account-email-throttle.js";
import type { LoginAttemptStore } from "../../application/login-attempt-store.js";
import type { Mailer } from "../../application/mailer.js";
import type { AccountEmailHandlerDependencies } from "../../application/use-cases/account-recovery/send-account-email.js";
import type { IAccountTokenRepository } from "../../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { createMailer } from "./create-mailer.js";
import type { MailConfig } from "./mail-config.js";
import { composeAccountEmail } from "./templates.js";

export function createAccountEmailRuntime(input: {
    config: MailConfig;
    attempts: LoginAttemptStore;
    users: Pick<IUserRepository, "findById">;
    accountTokens: IAccountTokenRepository;
    mailer?: Mailer;
    codeKey?: Buffer;
}): { mailer: Mailer; throttle: AccountEmailThrottle; handler: AccountEmailHandlerDependencies } {
    const mailer = input.mailer ?? createMailer(input.config);
    const throttle = new AccountEmailThrottle(input.attempts, input.config.rateLimit);
    return {
        mailer,
        throttle,
        handler: {
            users: input.users,
            accountTokens: input.accountTokens,
            mailer,
            throttle,
            compose: composeAccountEmail,
            publicUrl: input.config.publicUrl,
            dailyCap: input.config.dailyCap,
            codeKey: input.codeKey,
        },
    };
}
