import type { FeedbackStatus } from "../../../domain/enums.js";
import { NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IFeedbackRepository } from "../../../domain/repositories/feedback-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { feedbackView } from "./feedback-view.js";
import type { FeedbackView } from "./feedback-view.js";

export interface UpdateFeedbackStatusDependencies {
    feedback: IFeedbackRepository;
    users: Pick<IUserRepository, "findByIds">;
    unitOfWork: UnitOfWork;
    now: () => Date;
}

export class UpdateFeedbackStatus {
    constructor(private readonly deps: UpdateFeedbackStatusDependencies) {}

    async execute(input: {
        context: AuthenticatedContext;
        feedbackId: string;
        status: FeedbackStatus;
    }): Promise<FeedbackView> {
        assertPermission(input.context.role, Permission.FEEDBACK_MANAGE);
        if (!isUuid(input.feedbackId)) throw new NotFoundError("feedback not found");
        return this.deps.unitOfWork.run(async () => {
            const current = await this.deps.feedback.findById(input.feedbackId);
            if (!current) throw new NotFoundError("feedback not found");
            const updated = current.withStatus(input.status, this.deps.now());
            const author = (await this.deps.users.findByIds([current.userId])).at(0);
            if (!author) throw new NotFoundError("feedback not found");
            if (updated !== current) await this.deps.feedback.save(updated);
            return feedbackView(updated, author);
        });
    }
}
