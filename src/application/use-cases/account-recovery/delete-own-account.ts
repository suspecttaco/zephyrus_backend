import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { AccountRejectedError, UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountErasure } from "../../account-erasure.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import { proveIdentity } from "../../prove-identity.js";

export interface DeleteOwnAccountDependencies {
    users: Pick<IUserRepository, "findById">;
    currentPassword: CurrentPasswordGuard;
    codes: ChangeCodeGuard;
    erasure: AccountErasure;
    now: () => Date;
}

class CodeAlreadySpent extends Error {}

export class DeleteOwnAccount {
    constructor(private readonly deps: DeleteOwnAccountDependencies) {}

    async execute(input: RequestOrigin & { userId: string; currentPassword?: string; code?: string }): Promise<void> {
        const { users, codes, erasure, now } = this.deps;
        const user = await users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        codes.assertVerified(user);
        await proveIdentity(this.deps, user, input.currentPassword, input);
        const codeId = codes.required
            ? await codes.verify(user, AccountTokenPurpose.DELETE_ACCOUNT, input.code, input)
            : undefined;
        try {
            await erasure.erase({
                userId: user.id,
                actorId: user.id,
                ipAddress: input.ipAddress,
                // La contraseña o el correo pudieron cambiar entre la comprobación y el bloqueo.
                confirm: async (current) => {
                    if (current.passwordHash !== user.passwordHash) {
                        throw new AccountRejectedError("current_password_incorrect");
                    }
                    if (codeId === undefined) return;
                    if (!current.email.equals(user.email) || !(await codes.consume(codeId, now()))) {
                        throw new CodeAlreadySpent();
                    }
                },
            });
        } catch (error) {
            if (error instanceof CodeAlreadySpent) await codes.reject(user.id, input);
            throw error;
        }
    }
}
