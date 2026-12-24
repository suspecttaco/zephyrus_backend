import { MAX_CODE_ATTEMPTS, hashAccountCode, matchesAccountCode } from "../domain/account-code.js";
import type { AccountCodePurpose } from "../domain/entities/account-token.js";
import type { User } from "../domain/entities/user.js";
import { AccountRejectedError } from "../domain/errors.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { RequestOrigin } from "./current-password-guard.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";

export interface ChangeCodeGuardDependencies {
    // Ausente sin envío de correo: no se puede mandar un código, así que tampoco se exige.
    key: Buffer | undefined;
    accountTokens: IAccountTokenRepository;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

export class ChangeCodeGuard {
    constructor(private readonly deps: ChangeCodeGuardDependencies) {}

    get required(): boolean {
        return this.deps.key !== undefined;
    }

    assertVerified(user: User): void {
        if (this.required && !user.emailVerifiedAt) throw new AccountRejectedError("email_not_verified");
    }

    // Gasta un intento y devuelve el id del código; consumirlo queda para la transacción del cambio.
    async verify(
        user: User,
        purpose: AccountCodePurpose,
        code: string | undefined,
        origin: RequestOrigin,
    ): Promise<string> {
        const { key, accountTokens, now } = this.deps;
        if (code === undefined) throw new AccountRejectedError("code_required");
        const token = await accountTokens.registerAttempt(user.id, purpose, now(), MAX_CODE_ATTEMPTS);
        if (!key || token?.email !== user.email.toString()) return this.reject(user.id, origin);
        const hash = hashAccountCode(key, { id: token.id, userId: user.id, purpose }, code);
        if (!matchesAccountCode(token.tokenHash, hash)) return this.reject(user.id, origin);
        return token.id;
    }

    async consume(id: string, at: Date): Promise<boolean> {
        return (await this.deps.accountTokens.consumeById(id, at)) !== null;
    }

    async reject(userId: string, origin: RequestOrigin): Promise<never> {
        await this.deps.audit.record({
            action: "auth.change_code_rejected",
            ipAddress: origin.ipAddress,
            actorId: userId,
        });
        throw new AccountRejectedError("code_invalid_or_expired");
    }
}
