import { AccountRejectedError, UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface UnlinkGoogleDependencies {
    users: IUserRepository;
    currentPassword: CurrentPasswordGuard;
    unitOfWork: UnitOfWork;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
}

export class UnlinkGoogle {
    constructor(private readonly deps: UnlinkGoogleDependencies) {}

    async execute(input: RequestOrigin & { userId: string; currentPassword?: string }): Promise<void> {
        const { users, currentPassword, unitOfWork, dispatcher, audit } = this.deps;
        const user = await users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        if (!user.google) return;
        // Sin contraseña se quedaría sin ninguna forma de entrar.
        if (!user.hasPassword()) throw new AccountRejectedError("password_required_to_unlink");
        await currentPassword.assert(user, input.currentPassword, input);
        const unlinked = await unitOfWork.run(async () => {
            const current = await users.findByIdForUpdate(user.id);
            if (current?.passwordHash !== user.passwordHash) {
                throw new AccountRejectedError("current_password_incorrect");
            }
            if (!current.google) return false;
            await users.save(current.unlinkGoogle());
            return true;
        });
        if (!unlinked) return;
        await audit.record({ action: "auth.google_unlinked", ipAddress: input.ipAddress, actorId: user.id });
        await dispatcher.dispatch({ kind: "google_unlinked", userId: user.id });
    }
}
