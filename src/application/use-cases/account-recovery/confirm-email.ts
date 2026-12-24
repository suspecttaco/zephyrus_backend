import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { AccountRejectedError } from "../../../domain/errors.js";
import { hashRefreshToken as hashAccountToken } from "../../../domain/refresh-token.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { assertConfirmAllowed } from "../../account-email-throttle.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { UnitOfWork } from "../../unit-of-work.js";

interface Confirmation {
    userId: string;
    repeated: boolean;
}

export class ConfirmEmail {
    constructor(
        private readonly users: IUserRepository,
        private readonly tokens: IAccountTokenRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly throttle: AccountEmailThrottle,
        private readonly audit: SecurityAuditRecorder,
        private readonly now: () => Date,
    ) {}

    async execute(input: RequestOrigin & { token: string }): Promise<void> {
        await assertConfirmAllowed(this.throttle, this.audit, input);
        const confirmation = await this.unitOfWork.run(() => this.confirm(hashAccountToken(input.token)));
        if (!confirmation) {
            await this.throttle.recordConfirmFailure(input.ip);
            await this.audit.record({ action: "auth.account_token_rejected", ipAddress: input.ipAddress });
            throw new AccountRejectedError("token_invalid_or_expired");
        }
        if (confirmation.repeated) return;
        await this.audit.record({
            action: "auth.email_verified",
            ipAddress: input.ipAddress,
            actorId: confirmation.userId,
        });
    }

    private async confirm(hash: string): Promise<Confirmation | null> {
        const at = this.now();
        const record = await this.tokens.findByHash(hash);
        if (record?.purpose !== AccountTokenPurpose.VERIFY_EMAIL || record.expiresAt <= at) return null;
        const user = await this.users.findByIdForUpdate(record.userId);
        if (user?.email.toString() !== record.email) return null;
        const consumed = await this.tokens.consume(hash, AccountTokenPurpose.VERIFY_EMAIL, at);
        // Un enlace ya usado (doble pulsación) sigue siendo un éxito mientras la cuenta esté verificada.
        if (!consumed) return user.emailVerifiedAt ? { userId: user.id, repeated: true } : null;
        await this.users.save(user.verifyEmail(at));
        await this.tokens.invalidate(user.id, at, AccountTokenPurpose.VERIFY_EMAIL);
        return { userId: user.id, repeated: false };
    }
}
