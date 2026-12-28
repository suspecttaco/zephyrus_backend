import { randomUUID } from "node:crypto";
import { SupportKind, SupportRequest } from "../../../domain/entities/support-request.js";
import { AccountRejectedError, BusinessConflictError, EmailAlreadyRegisteredError } from "../../../domain/errors.js";
import type { IAccountTokenRepository } from "../../../domain/repositories/account-token-repository.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import {
    assertSupportable,
    invalidateSupportTokens,
    lockSupportAccount,
    recordSupportEvent,
} from "../../support-requests.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertWindow, supportTarget } from "./support-action.js";
import type { SupportActionInput } from "./support-action.js";
import { supportRequestViews } from "./support-request-view.js";
import type { SupportRequestView } from "./support-request-view.js";

const DAY_MS = 86_400_000;
const ACCOUNT_WINDOW_MS = 30 * DAY_MS;
const MAX_PER_ACCOUNT = 3;
const MAX_PER_ADMIN = 5;

export interface RequestEmailChangeDependencies {
    requests: ISupportRequestRepository;
    users: IUserRepository;
    accountTokens: IAccountTokenRepository;
    unitOfWork: UnitOfWork;
    events: DomainEventRecorder;
    currentPassword: CurrentPasswordGuard;
    mailEnabled: boolean;
    onQueued: () => void;
    now: () => Date;
}

export class RequestEmailChange {
    constructor(private readonly deps: RequestEmailChangeDependencies) {}

    async execute(
        input: SupportActionInput & RequestOrigin & { newEmail: string; currentPassword?: string },
    ): Promise<SupportRequestView> {
        const { requests, users, accountTokens, unitOfWork, events, now } = this.deps;
        const { context, newEmail } = input;
        const { actor, user } = await supportTarget(users, context, input.userId, this.deps.mailEnabled);
        // Una sesión abierta en un equipo desatendido no basta para iniciar el cambio.
        if (actor.hasPassword()) await this.deps.currentPassword.assert(actor, input.currentPassword, input);
        const request = await unitOfWork.run(async () => {
            const current = await lockSupportAccount(users, user.id);
            assertSupportable(actor.id, current);
            const previousEmail = current.email.toString();
            if (previousEmail === newEmail) throw new AccountRejectedError("email_unchanged");
            if (await users.findByEmail(newEmail)) throw new EmailAlreadyRegisteredError("email already registered");
            if (await requests.findOpenByUser(current.id)) {
                throw new BusinessConflictError("there is already an open request for this account");
            }
            const at = now();
            const byAccount = await requests.createdSince(
                { userId: current.id },
                SupportKind.EMAIL_CHANGE,
                new Date(at.getTime() - ACCOUNT_WINDOW_MS),
            );
            assertWindow(byAccount, MAX_PER_ACCOUNT, ACCOUNT_WINDOW_MS, at);
            const byAdmin = await requests.createdSince(
                { requestedBy: actor.id },
                SupportKind.EMAIL_CHANGE,
                new Date(at.getTime() - DAY_MS),
            );
            assertWindow(byAdmin, MAX_PER_ADMIN, DAY_MS, at);
            const created = SupportRequest.emailChange({
                id: randomUUID(),
                userId: current.id,
                requestedBy: actor.id,
                reason: input.reason,
                previousEmail,
                newEmail,
                now: at,
            });
            await invalidateSupportTokens(accountTokens, current.id, at);
            await requests.insert(created);
            await recordSupportEvent(events, created, context);
            return created;
        });
        const [view] = await supportRequestViews(users, [request]);
        this.deps.onQueued();
        return view;
    }
}
