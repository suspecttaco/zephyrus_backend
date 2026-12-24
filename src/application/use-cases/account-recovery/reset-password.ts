import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import type { AccountToken } from "../../../domain/entities/account-token.js";
import { RefreshRevocationReason } from "../../../domain/entities/refresh-session.js";
import { AccountRejectedError } from "../../../domain/errors.js";
import { hashRefreshToken as hashAccountToken } from "../../../domain/refresh-token.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import { assertConfirmAllowed } from "../../account-email-throttle.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import { storeNewCredentials } from "../../credential-change.js";
import type { CredentialChangeDependencies } from "../../credential-change.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { LoginThrottle } from "../../login-throttle.js";
import type { PasswordHasher } from "../../password-hasher.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface ResetPasswordDependencies extends CredentialChangeDependencies {
    hasher: PasswordHasher;
    unitOfWork: UnitOfWork;
    throttle: AccountEmailThrottle;
    loginThrottle: LoginThrottle;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

export class ResetPassword {
    constructor(private readonly deps: ResetPasswordDependencies) {}

    async execute(input: RequestOrigin & { token: string; newPassword: string }): Promise<void> {
        const { accountTokens, hasher, unitOfWork, throttle, revoker, now } = this.deps;
        await assertConfirmAllowed(throttle, this.deps.audit, input);
        const hash = hashAccountToken(input.token);
        // Comprobación previa: un token inservible no debe pagar el coste del hash de la contraseña.
        const record = await accountTokens.findByHash(hash);
        if (!record || !this.isUsable(record)) return this.reject(input);
        const passwordHash = await hasher.hash(input.newPassword);
        const change = await unitOfWork.run(async () => {
            const at = now();
            const user = await this.deps.users.findByIdForUpdate(record.userId);
            if (user?.email.toString() !== record.email) return null;
            if (!(await accountTokens.consume(hash, AccountTokenPurpose.RESET_PASSWORD, at))) return null;
            const updated = user.withNewPassword(passwordHash, at).verifyEmail(at);
            const revoked = await storeNewCredentials(this.deps, updated, RefreshRevocationReason.PASSWORD_RESET, at);
            return { userId: user.id, email: record.email, revoked };
        });
        if (!change) return this.reject(input);
        await revoker.blacklist(change.revoked);
        await this.deps.loginThrottle.reset(change.email, input.ip);
        await this.deps.dispatcher.dispatch({ kind: "password_changed", userId: change.userId });
        await this.deps.audit.record({
            action: "auth.password_reset_completed",
            ipAddress: input.ipAddress,
            actorId: change.userId,
        });
    }

    private isUsable(record: AccountToken): boolean {
        return (
            record.purpose === AccountTokenPurpose.RESET_PASSWORD &&
            record.usedAt === null &&
            record.expiresAt > this.deps.now()
        );
    }

    private async reject(input: RequestOrigin): Promise<never> {
        await this.deps.throttle.recordConfirmFailure(input.ip);
        await this.deps.audit.record({ action: "auth.account_token_rejected", ipAddress: input.ipAddress });
        throw new AccountRejectedError("token_invalid_or_expired");
    }
}
