import { SupportCanceller } from "../../../domain/entities/support-request.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { closeSupportRequest } from "../../support-requests.js";
import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import type { User } from "../../../domain/entities/user.js";
import { AccountRejectedError, EmailAlreadyRegisteredError, ForbiddenError } from "../../../domain/errors.js";
import { NotFoundError, UniqueConstraintViolationError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import { proveIdentity } from "../../prove-identity.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { VerificationSender } from "../../verification-sender.js";

export interface EmailChangeDependencies {
    accountTokens: IAccountTokenRepository;
    currentPassword: CurrentPasswordGuard;
    codes: ChangeCodeGuard;
    verification: Pick<VerificationSender, "request">;
    dispatcher: AccountEmailDispatcher;
    now: () => Date;
    support: { requests: ISupportRequestRepository; events: DomainEventRecorder };
}

interface OwnershipProof {
    passwordHash: string | null;
    email: User["email"];
    codeId?: string;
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
        code?: string;
        origin?: RequestOrigin;
    }): Promise<User> {
        const id = input.userId.toLowerCase();
        const isSelf = id === input.context.ownerUserId;
        // Se autoriza antes de consultar para no revelar a un no administrador si el usuario ajeno existe.
        assertPermission(input.context.role, isSelf ? Permission.USERS_READ_SELF : Permission.USERS_CHANGE_ROLE);
        const origin = input.origin ?? { ip: "unknown", ipAddress: null };

        // La contraseña se verifica antes de abrir la transacción para no retener la fila durante el hash.
        const proof = isSelf ? await this.proveOwnership(id, input, origin) : undefined;
        const { codes } = this.emailChange;

        const change = await this.unitOfWork.run(async () => {
            const user = isUuid(id) ? await this.users.findByIdForUpdate(id) : null;
            if (!user || user.isDeleted()) throw new NotFoundError("user not found");

            const next = user.withProfile(input.changes);
            const changesEmail = !next.email.equals(user.email);
            // Con el correo de otra cuenta se tomaría la cuenta mediante «olvidé mi contraseña».
            if (changesEmail && !isSelf) throw new ForbiddenError("forbidden");
            if (changesEmail && this.isProofStale(user, proof)) {
                throw new AccountRejectedError("current_password_required");
            }
            const holder = await this.users.findByEmail(next.email.toString());
            if (holder && holder.id !== user.id) throw new EmailAlreadyRegisteredError("email already registered");
            // Después del 409 y antes de escribir: un cambio fallido no gasta el código.
            if (changesEmail && proof?.codeId !== undefined) {
                if (!(await codes.consume(proof.codeId, this.emailChange.now()))) return null;
            }
            try {
                await this.users.save(next);
            } catch (error) {
                if (error instanceof UniqueConstraintViolationError) {
                    throw new EmailAlreadyRegisteredError("email already registered");
                }
                throw error;
            }
            if (changesEmail) await this.retirePreviousEmail(user.id);
            return { updated: next, previous: changesEmail ? user : null };
        });

        if (!change) return codes.reject(id, origin);
        const { updated, previous } = change;
        if (previous) await this.announceEmailChange(previous, updated, origin);
        return updated;
    }

    // Un cambio de soporte pendiente se pidió para el correo anterior: se cierra junto con sus enlaces.
    private async retirePreviousEmail(userId: string): Promise<void> {
        const { accountTokens, support, now } = this.emailChange;
        const at = now();
        const open = await support.requests.findOpenByUser(userId);
        if (open) {
            const deps = { requests: support.requests, accountTokens, events: support.events };
            await closeSupportRequest(deps, open.cancel(SupportCanceller.USER, at), at, {
                ownerUserId: userId,
                ipAddress: null,
            });
        }
        await accountTokens.invalidate(userId, at);
    }

    private async proveOwnership(
        id: string,
        input: { changes: { email?: string }; currentPassword?: string; code?: string },
        origin: RequestOrigin,
    ): Promise<OwnershipProof | undefined> {
        const { codes } = this.emailChange;
        if (input.changes.email === undefined || !isUuid(id)) return undefined;
        const user = await this.users.findById(id);
        if (!user || user.withProfile(input.changes).email.equals(user.email)) return undefined;
        if (this.isUnprotected(user)) return undefined;
        codes.assertVerified(user);
        await proveIdentity(this.emailChange, user, input.currentPassword, origin);
        const codeId = codes.required
            ? await codes.verify(user, AccountTokenPurpose.CHANGE_EMAIL, input.code, origin)
            : undefined;
        return { passwordHash: user.passwordHash, email: user.email, codeId };
    }

    // Sin envío de correo, una cuenta con contraseña y sin confirmar cambia su correo sin prueba; sin contraseña, nunca.
    private isUnprotected(user: User): boolean {
        return user.hasPassword() && !this.emailChange.codes.required && !user.emailVerifiedAt;
    }

    // La fila pudo cambiar entre la prueba y el bloqueo.
    private isProofStale(user: User, proof: OwnershipProof | undefined): boolean {
        if (this.isUnprotected(user)) return false;
        if (user.passwordHash !== proof?.passwordHash) return true;
        return this.emailChange.codes.required && !user.email.equals(proof.email);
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
