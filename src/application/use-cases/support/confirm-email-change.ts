import { AccountTokenPurpose } from "../../../domain/entities/account-token.js";
import { SupportFailure, SupportStatus } from "../../../domain/entities/support-request.js";
import { AccountRejectedError, EmailAlreadyRegisteredError } from "../../../domain/errors.js";
import { hashRefreshToken as hashAccountToken } from "../../../domain/refresh-token.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { assertConfirmAllowed } from "../../account-email-throttle.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import { changeBlocker, closeSupportRequest, lockSupportAccount, recordSupportEvent } from "../../support-requests.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface ConfirmEmailChangeDependencies {
    requests: ISupportRequestRepository;
    users: IUserRepository;
    accountTokens: IAccountTokenRepository;
    unitOfWork: UnitOfWork;
    events: DomainEventRecorder;
    throttle: AccountEmailThrottle;
    audit: SecurityAuditRecorder;
    onQueued: () => void;
    now: () => Date;
}

type Outcome =
    { type: "confirmed" | "repeated"; appliesAt: Date | null } | { type: "failed"; failure: SupportFailure } | null;

export class ConfirmEmailChange {
    constructor(private readonly deps: ConfirmEmailChangeDependencies) {}

    async execute(input: RequestOrigin & { token: string }): Promise<{ appliesAt: Date | null }> {
        await assertConfirmAllowed(this.deps.throttle, this.deps.audit, input);
        const outcome = await this.deps.unitOfWork.run(() => this.confirm(hashAccountToken(input.token)));
        if (outcome?.type === "failed" && outcome.failure === SupportFailure.EMAIL_TAKEN) {
            throw new EmailAlreadyRegisteredError("email already registered");
        }
        if (!outcome || outcome.type === "failed") {
            await this.deps.throttle.recordConfirmFailure(input.ip);
            await this.deps.audit.record({ action: "auth.account_token_rejected", ipAddress: input.ipAddress });
            throw new AccountRejectedError("token_invalid_or_expired");
        }
        if (outcome.type === "confirmed") this.deps.onQueued();
        return { appliesAt: outcome.appliesAt };
    }

    private async confirm(hash: string): Promise<Outcome> {
        const { requests, users, accountTokens, events, now } = this.deps;
        const found = await accountTokens.findByHash(hash);
        if (found?.purpose !== AccountTokenPurpose.SUPPORT_CONFIRM_EMAIL) return null;
        const user = await lockSupportAccount(users, found.userId);
        const record = await accountTokens.findByHash(hash);
        const request = await requests.findOpenByUser(found.userId);
        const at = now();
        if (!record || record.expiresAt <= at || request?.newEmail !== record.email) return null;
        // Un token de una solicitud anterior no actúa sobre la nueva.
        if (record.createdAt < request.createdAt) return null;
        if (request.status === SupportStatus.SCHEDULED) {
            return record.usedAt === null ? null : { type: "repeated", appliesAt: request.appliesAt };
        }
        if (request.expiresAt !== null && request.expiresAt <= at) return null;
        const failure = await changeBlocker(users, request, user);
        const context = { ownerUserId: request.userId, ipAddress: null };
        if (failure !== null) {
            await closeSupportRequest(this.deps, request.fail(failure, at), at, context);
            return { type: "failed", failure };
        }
        if (!(await accountTokens.consume(hash, AccountTokenPurpose.SUPPORT_CONFIRM_EMAIL, at))) return null;
        const confirmed = request.confirm(at);
        await requests.save(confirmed);
        await accountTokens.invalidate(request.userId, at, AccountTokenPurpose.SUPPORT_CONFIRM_EMAIL);
        await recordSupportEvent(events, confirmed, context);
        return { type: "confirmed", appliesAt: confirmed.appliesAt };
    }
}
