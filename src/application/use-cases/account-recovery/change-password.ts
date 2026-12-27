import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { RefreshRevocationReason } from "../../../domain/entities/refresh-session.js";
import type { User } from "../../../domain/entities/user.js";
import { AccountRejectedError, UnauthenticatedError } from "../../../domain/errors.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";
import { storeNewCredentials } from "../../credential-change.js";
import type { CredentialChangeDependencies } from "../../credential-change.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import type { PasswordHasher } from "../../password-hasher.js";
import { proveIdentity } from "../../prove-identity.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface ChangePasswordDependencies extends CredentialChangeDependencies {
    hasher: PasswordHasher;
    unitOfWork: UnitOfWork;
    currentPassword: CurrentPasswordGuard;
    codes: ChangeCodeGuard;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

export class ChangePassword {
    constructor(private readonly deps: ChangePasswordDependencies) {}

    async execute(
        input: RequestOrigin & { userId: string; currentPassword?: string; newPassword: string; code?: string },
    ): Promise<User> {
        const { users, hasher, unitOfWork, revoker, codes, now } = this.deps;
        const user = await users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        codes.assertVerified(user);
        await proveIdentity(this.deps, user, input.currentPassword, input);
        const codeId = codes.required
            ? await codes.verify(user, AccountTokenPurpose.CHANGE_PASSWORD, input.code, input)
            : undefined;
        const passwordHash = await hasher.hash(input.newPassword);
        const change = await unitOfWork.run(async () => {
            const at = now();
            const current = await users.findByIdForUpdate(user.id);
            if (current?.passwordHash !== user.passwordHash) {
                throw new AccountRejectedError("current_password_incorrect");
            }
            // Antes de cualquier escritura: si otro lo gastó, la transacción no deja nada.
            if (codeId !== undefined && !(await codes.consume(codeId, at))) return null;
            const updated = current.withNewPassword(passwordHash, at);
            const revoked = await storeNewCredentials(this.deps, updated, RefreshRevocationReason.PASSWORD_CHANGED, at);
            return { updated, revoked };
        });
        if (!change) return codes.reject(user.id, input);
        await revoker.blacklist(change.revoked);
        await this.deps.dispatcher.dispatch({ kind: "password_changed", userId: user.id });
        await this.deps.audit.record({
            action: "auth.password_changed",
            ipAddress: input.ipAddress,
            actorId: user.id,
        });
        return change.updated;
    }
}
