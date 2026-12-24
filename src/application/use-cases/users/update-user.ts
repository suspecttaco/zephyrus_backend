import type { User } from "../../../domain/entities/user.js";
import { AccountRejectedError, EmailAlreadyRegisteredError } from "../../../domain/errors.js";
import { NotFoundError, UniqueConstraintViolationError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { VerificationSender } from "../../verification-sender.js";

export interface EmailChangeDependencies {
    accountTokens: IAccountTokenRepository;
    currentPassword: CurrentPasswordGuard;
    verification: Pick<VerificationSender, "request">;
    dispatcher: AccountEmailDispatcher;
    now: () => Date;
}

export class UpdateUser {
    constructor(
        private readonly users: IUserRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly emailChange: EmailChangeDependencies,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        userId: string;
        changes: { name?: string; email?: string };
        currentPassword?: string;
        origin?: RequestOrigin;
    }): Promise<User> {
        const id = input.userId.toLowerCase();
        const isSelf = id === input.context.ownerUserId;
        // Se autoriza antes de consultar para no revelar a un no administrador si el usuario ajeno existe.
        assertPermission(input.context.role, isSelf ? Permission.USERS_READ_SELF : Permission.USERS_CHANGE_ROLE);
        const origin = input.origin ?? { ip: "unknown", ipAddress: null };

        // La contraseña se verifica antes de abrir la transacción para no retener la fila durante el hash.
        const provenHash = isSelf ? await this.proveOwnership(id, input, origin) : undefined;

        const { updated, previous } = await this.unitOfWork.run(async () => {
            const user = isUuid(id) ? await this.users.findByIdForUpdate(id) : null;
            if (!user) throw new NotFoundError("user not found");

            const next = user.withProfile(input.changes);
            const changesEmail = !next.email.equals(user.email);
            if (changesEmail && isSelf && user.emailVerifiedAt && user.passwordHash !== provenHash) {
                throw new AccountRejectedError("current_password_required");
            }
            const holder = await this.users.findByEmail(next.email.toString());
            if (holder && holder.id !== user.id) throw new EmailAlreadyRegisteredError("email already registered");
            try {
                await this.users.save(next);
            } catch (error) {
                if (error instanceof UniqueConstraintViolationError) {
                    throw new EmailAlreadyRegisteredError("email already registered");
                }
                throw error;
            }
            if (changesEmail) await this.emailChange.accountTokens.invalidate(user.id, this.emailChange.now());
            return { updated: next, previous: changesEmail ? user : null };
        });

        if (previous) await this.announceEmailChange(previous, updated, origin);
        return updated;
    }

    private async proveOwnership(
        id: string,
        input: { changes: { email?: string }; currentPassword?: string },
        origin: RequestOrigin,
    ): Promise<string | undefined> {
        if (input.changes.email === undefined || !isUuid(id)) return undefined;
        const user = await this.users.findById(id);
        if (!user?.emailVerifiedAt || user.withProfile(input.changes).email.equals(user.email)) return undefined;
        await this.emailChange.currentPassword.assert(user, input.currentPassword, origin);
        return user.passwordHash;
    }

    private async announceEmailChange(previous: User, updated: User, origin: RequestOrigin): Promise<void> {
        await this.emailChange.verification.request(updated, origin.ip, origin.ipAddress);
        if (!previous.emailVerifiedAt) return;
        await this.emailChange.dispatcher.dispatch({
            kind: "email_changed",
            userId: updated.id,
            previousEmail: previous.email.toString(),
        });
    }
}
