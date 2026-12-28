import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { SupportCanceller, SupportStatus } from "../../../domain/entities/support-request.js";
import type { SupportRequest } from "../../../domain/entities/support-request.js";
import { AccountRejectedError, BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import { hashRefreshToken as hashAccountToken } from "../../../domain/refresh-token.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { assertConfirmAllowed } from "../../account-email-throttle.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import { assertSupportable, closeSupportRequest, lockSupportAccount } from "../../support-requests.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface CancelEmailChangeDependencies {
    requests: ISupportRequestRepository;
    users: IUserRepository;
    accountTokens: IAccountTokenRepository;
    unitOfWork: UnitOfWork;
    events: DomainEventRecorder;
    throttle: AccountEmailThrottle;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

export class CancelEmailChange {
    constructor(private readonly deps: CancelEmailChangeDependencies) {}

    async byAdmin(input: { context: AuthenticatedContext; requestId: string }): Promise<void> {
        const { context } = input;
        assertPermission(context.role, Permission.SUPPORT_MANAGE);
        const { requests, users, unitOfWork } = this.deps;
        await unitOfWork.run(async () => {
            const found = await requests.findById(input.requestId);
            if (!found) throw new NotFoundError("support request not found");
            const user = await lockSupportAccount(users, found.userId);
            const request = await requests.findById(found.id);
            if (!request) throw new NotFoundError("support request not found");
            assertSupportable(context.ownerUserId, user);
            if (request.status === SupportStatus.CANCELLED) return;
            if (!request.isOpen()) throw new BusinessConflictError("the request is already closed");
            await this.cancel(request, SupportCanceller.ADMIN, context);
        });
    }

    async byUser(input: { userId: string; ipAddress: string | null }): Promise<void> {
        const { requests, users, unitOfWork } = this.deps;
        await unitOfWork.run(async () => {
            await lockSupportAccount(users, input.userId);
            const request = await requests.findOpenByUser(input.userId);
            if (!request) throw new NotFoundError("there is no open request");
            // Sin IP: la bitácora la ven los administradores.
            await this.cancel(request, SupportCanceller.USER, { ownerUserId: input.userId, ipAddress: null });
        });
    }

    async byToken(input: RequestOrigin & { token: string }): Promise<void> {
        await assertConfirmAllowed(this.deps.throttle, this.deps.audit, input);
        const hash = hashAccountToken(input.token);
        const cancelled = await this.deps.unitOfWork.run(async () => {
            const { requests, users, accountTokens, now } = this.deps;
            const found = await accountTokens.findByHash(hash);
            if (found?.purpose !== AccountTokenPurpose.SUPPORT_CANCEL_EMAIL) return false;
            await lockSupportAccount(users, found.userId);
            const request = await requests.findOpenByUser(found.userId);
            if (request?.previousEmail !== found.email || found.createdAt < request.createdAt) return false;
            if (!(await accountTokens.consume(hash, AccountTokenPurpose.SUPPORT_CANCEL_EMAIL, now()))) return false;
            await this.cancel(request, SupportCanceller.OLD_EMAIL, { ownerUserId: request.userId, ipAddress: null });
            return true;
        });
        if (cancelled) return;
        await this.deps.throttle.recordConfirmFailure(input.ip);
        await this.deps.audit.record({ action: "auth.account_token_rejected", ipAddress: input.ipAddress });
        throw new AccountRejectedError("token_invalid_or_expired");
    }

    private async cancel(
        request: SupportRequest,
        by: SupportCanceller,
        context: { ownerUserId: string; ipAddress?: string | null },
    ): Promise<void> {
        const at = this.deps.now();
        await closeSupportRequest(this.deps, request.cancel(by, at), at, context);
    }
}
