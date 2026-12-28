import { AccountTokenPurpose } from "../domain/entities/account-token.js";
import { SupportFailure, SupportKind, SupportStatus } from "../domain/entities/support-request.js";
import type { SupportRequest } from "../domain/entities/support-request.js";
import { DomainEventType } from "../domain/domain-event-types.js";
import { UserRole } from "../domain/enums.js";
import { ForbiddenError, NotFoundError } from "../domain/errors.js";
import type { User } from "../domain/entities/user.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import type { ISupportRequestRepository } from "../domain/repositories/support-request-repository.js";
import type { DomainEventRecorder } from "./domain-event-recorder.js";

type Users = Pick<IUserRepository, "findById" | "findByIdForUpdate" | "lockIdsByRole">;

// Administradores y después la cuenta, el mismo orden que el borrado y el cambio de rol. Con esto quedan
// serializadas todas las escrituras de solicitudes de una cuenta.
export async function lockSupportAccount(users: Users, userId: string): Promise<User | null> {
    await users.lockIdsByRole(UserRole.SYSTEM_ADMIN);
    return users.findByIdForUpdate(userId);
}

export function assertSupportable(actorId: string, user: User | null): asserts user is User {
    if (!user || user.isDeleted()) throw new NotFoundError("user not found");
    if (user.id === actorId || user.role === UserRole.SYSTEM_ADMIN) throw new ForbiddenError("forbidden");
}

export async function changeBlocker(
    users: Pick<IUserRepository, "findById" | "findByEmail">,
    request: SupportRequest,
    user: User | null,
): Promise<SupportFailure | null> {
    if (!user || user.isDeleted() || user.role === UserRole.SYSTEM_ADMIN) return SupportFailure.ACCOUNT_UNAVAILABLE;
    if (
        user.email.toString() !== request.previousEmail ||
        (user.credentialsChangedAt !== null && user.credentialsChangedAt > request.createdAt)
    ) {
        return SupportFailure.ACCOUNT_CHANGED;
    }
    const requester = await users.findById(request.requestedBy);
    if (!requester || requester.isDeleted() || requester.role !== UserRole.SYSTEM_ADMIN) {
        return SupportFailure.REQUESTER_NOT_ADMIN;
    }
    const holder = request.newEmail === null ? null : await users.findByEmail(request.newEmail);
    return holder && holder.id !== user.id ? SupportFailure.EMAIL_TAKEN : null;
}

function eventTypeOf(request: SupportRequest): DomainEventType {
    if (request.kind === SupportKind.PASSWORD_LINK) {
        return request.status === SupportStatus.FAILED
            ? DomainEventType.USER_SUPPORT_PASSWORD_LINK_FAILED
            : DomainEventType.USER_SUPPORT_PASSWORD_LINK_REQUESTED;
    }
    switch (request.status) {
        case SupportStatus.AWAITING_CONFIRMATION:
            return DomainEventType.USER_SUPPORT_EMAIL_CHANGE_REQUESTED;
        case SupportStatus.SCHEDULED:
            return DomainEventType.USER_SUPPORT_EMAIL_CHANGE_CONFIRMED;
        case SupportStatus.CANCELLED:
            return DomainEventType.USER_SUPPORT_EMAIL_CHANGE_CANCELLED;
        case SupportStatus.APPLIED:
            return DomainEventType.USER_SUPPORT_EMAIL_CHANGE_APPLIED;
        default:
            return DomainEventType.USER_SUPPORT_EMAIL_CHANGE_FAILED;
    }
}

// La bitácora la ven los administradores: nunca lleva correos ni el motivo.
export async function recordSupportEvent(
    events: DomainEventRecorder,
    request: SupportRequest,
    context: { ownerUserId: string; ipAddress?: string | null },
): Promise<void> {
    await events.record({
        type: eventTypeOf(request),
        aggregateId: request.userId,
        groupId: null,
        context,
        after: {
            requestId: request.id,
            status: request.status,
            ...(request.cancelledBy === null ? {} : { cancelledBy: request.cancelledBy }),
            ...(request.failureReason === null ? {} : { failureReason: request.failureReason }),
        },
    });
}

export async function invalidateSupportTokens(
    tokens: Pick<IAccountTokenRepository, "invalidate">,
    userId: string,
    at: Date,
): Promise<void> {
    await tokens.invalidate(userId, at, AccountTokenPurpose.SUPPORT_CONFIRM_EMAIL);
    await tokens.invalidate(userId, at, AccountTokenPurpose.SUPPORT_CANCEL_EMAIL);
}

export async function closeSupportRequest(
    deps: {
        requests: Pick<ISupportRequestRepository, "save">;
        accountTokens: Pick<IAccountTokenRepository, "invalidate">;
        events: DomainEventRecorder;
    },
    closed: SupportRequest,
    at: Date,
    context: { ownerUserId: string; ipAddress?: string | null },
): Promise<void> {
    await deps.requests.save(closed);
    // Un enlace de contraseña convive con un cambio abierto: cerrarlo no puede quitarle a la persona el de cancelar.
    if (closed.kind === SupportKind.EMAIL_CHANGE) await invalidateSupportTokens(deps.accountTokens, closed.userId, at);
    await recordSupportEvent(deps.events, closed, context);
}
