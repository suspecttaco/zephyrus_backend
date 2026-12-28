import { randomUUID } from "node:crypto";
import { SupportKind, SupportRequest } from "../../../domain/entities/support-request.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { assertSupportable, lockSupportAccount, recordSupportEvent } from "../../support-requests.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertWindow, supportTarget } from "./support-action.js";
import type { SupportActionInput } from "./support-action.js";
import { supportRequestViews } from "./support-request-view.js";
import type { SupportRequestView } from "./support-request-view.js";

const COOLDOWN_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
const MAX_PER_DAY = 3;

export interface SendSupportPasswordLinkDependencies {
    requests: ISupportRequestRepository;
    users: IUserRepository;
    unitOfWork: UnitOfWork;
    events: DomainEventRecorder;
    mailEnabled: boolean;
    onQueued: () => void;
    now: () => Date;
}

export class SendSupportPasswordLink {
    constructor(private readonly deps: SendSupportPasswordLinkDependencies) {}

    async execute(input: SupportActionInput): Promise<SupportRequestView> {
        const { requests, users, unitOfWork, events, now } = this.deps;
        const { context } = input;
        const { user } = await supportTarget(users, context, input.userId, this.deps.mailEnabled);
        const request = await unitOfWork.run(async () => {
            const current = await lockSupportAccount(users, user.id);
            assertSupportable(context.ownerUserId, current);
            const at = now();
            const recent = await requests.createdSince(
                { userId: current.id },
                SupportKind.PASSWORD_LINK,
                new Date(at.getTime() - DAY_MS),
            );
            assertWindow(recent, 1, COOLDOWN_MS, at);
            assertWindow(recent, MAX_PER_DAY, DAY_MS, at);
            const created = SupportRequest.passwordLink({
                id: randomUUID(),
                userId: current.id,
                requestedBy: context.ownerUserId,
                reason: input.reason,
                previousEmail: current.email.toString(),
                now: at,
            });
            await requests.insert(created);
            await recordSupportEvent(events, created, context);
            return created;
        });
        const [view] = await supportRequestViews(users, [request]);
        this.deps.onQueued();
        return view;
    }
}
