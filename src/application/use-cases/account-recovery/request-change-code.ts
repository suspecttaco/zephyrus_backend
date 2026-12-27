import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { TooManyAttemptsError, UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import { proveIdentity } from "../../prove-identity.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";

const PURPOSES = {
    password: AccountTokenPurpose.CHANGE_PASSWORD,
    email: AccountTokenPurpose.CHANGE_EMAIL,
    delete_account: AccountTokenPurpose.DELETE_ACCOUNT,
} as const;

export interface RequestChangeCodeDependencies {
    users: IUserRepository;
    codes: ChangeCodeGuard;
    currentPassword: CurrentPasswordGuard;
    throttle: AccountEmailThrottle;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
}

export class RequestChangeCode {
    constructor(private readonly deps: RequestChangeCodeDependencies) {}

    // Devuelve false si no hace falta código.
    async execute(
        input: RequestOrigin & { userId: string; purpose: keyof typeof PURPOSES; currentPassword?: string },
    ): Promise<boolean> {
        const { users, codes, throttle, dispatcher, audit } = this.deps;
        if (!codes.required) return false;
        const user = await users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        codes.assertVerified(user);
        await proveIdentity(this.deps, user, input.currentPassword, input);
        const purpose = PURPOSES[input.purpose];
        const retryAfter = await throttle.consume(purpose, user.id, input.ip);
        if (retryAfter > 0) {
            await audit.record({
                action: "auth.account_email_throttled",
                ipAddress: input.ipAddress,
                identifier: user.email.toString(),
            });
            throw new TooManyAttemptsError(retryAfter);
        }
        await dispatcher.dispatch({ kind: `${purpose}_code`, userId: user.id });
        await audit.record({ action: "auth.change_code_requested", ipAddress: input.ipAddress, actorId: user.id });
        return true;
    }
}
