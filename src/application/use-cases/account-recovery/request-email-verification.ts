import { TooManyAttemptsError, UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";

export class RequestEmailVerification {
    constructor(
        private readonly users: IUserRepository,
        private readonly dispatcher: AccountEmailDispatcher,
        private readonly throttle: AccountEmailThrottle,
        private readonly audit: SecurityAuditRecorder,
    ) {}

    async execute(input: RequestOrigin & { userId: string }): Promise<void> {
        const user = await this.users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        if (user.emailVerifiedAt) return;
        const email = user.email.toString();
        const retryAfter = await this.throttle.consume("verify", email, input.ip);
        if (retryAfter > 0) {
            await this.audit.record({
                action: "auth.account_email_throttled",
                ipAddress: input.ipAddress,
                identifier: email,
            });
            throw new TooManyAttemptsError(retryAfter);
        }
        await this.dispatcher.dispatch({ kind: "verify_email", userId: user.id });
    }
}
