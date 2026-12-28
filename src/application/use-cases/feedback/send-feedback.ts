import { randomUUID } from "node:crypto";
import { Feedback } from "../../../domain/entities/feedback.js";
import type { FeedbackType } from "../../../domain/enums.js";
import { TooManyAttemptsError, UnauthenticatedError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IFeedbackRepository } from "../../../domain/repositories/feedback-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { FeedbackThrottle } from "../../feedback-throttle.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface SendFeedbackDependencies {
    feedback: IFeedbackRepository;
    users: Pick<IUserRepository, "findByIdForUpdate">;
    throttle: FeedbackThrottle;
    unitOfWork: UnitOfWork;
    now: () => Date;
}

export interface SendFeedbackInput {
    context: AuthenticatedContext;
    ip: string;
    type: FeedbackType;
    message: string;
    page?: string;
    appVersion?: string;
    userAgent?: string;
    screenWidth?: number;
    screenHeight?: number;
}

export class SendFeedback {
    constructor(private readonly deps: SendFeedbackDependencies) {}

    async execute(input: SendFeedbackInput): Promise<Feedback> {
        const { context, ip, ...content } = input;
        assertPermission(context.role, Permission.FEEDBACK_SEND);
        const wait = await this.deps.throttle.consume(context.ownerUserId, ip);
        if (wait > 0) throw new TooManyAttemptsError(wait);
        return this.deps.unitOfWork.run(async () => {
            // El bloqueo de la fila espera a un borrado de cuenta en curso: no quedan comentarios huérfanos.
            const user = await this.deps.users.findByIdForUpdate(context.ownerUserId);
            if (!user || user.isDeleted()) throw new UnauthenticatedError("account no longer exists");
            const feedback = Feedback.create({ ...content, id: randomUUID(), userId: user.id, now: this.deps.now() });
            await this.deps.feedback.create(feedback);
            return feedback;
        });
    }
}
