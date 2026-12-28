import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { FeedbackSearchQuery, IFeedbackRepository } from "../../../domain/repositories/feedback-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { feedbackView } from "./feedback-view.js";
import type { FeedbackView } from "./feedback-view.js";

export class ListFeedback {
    constructor(
        private readonly feedback: IFeedbackRepository,
        private readonly users: Pick<IUserRepository, "findByIds">,
    ) {}

    async execute(input: { context: AuthenticatedContext; query: FeedbackSearchQuery }): Promise<Page<FeedbackView>> {
        assertPermission(input.context.role, Permission.FEEDBACK_MANAGE);
        const page = await this.feedback.search(input.query);
        const found = await this.users.findByIds([...new Set(page.items.map((item) => item.userId))]);
        const authors = new Map(found.map((user) => [user.id, user]));
        const items = page.items.flatMap((item) => {
            const author = authors.get(item.userId);
            return author ? [feedbackView(item, author)] : [];
        });
        return { items, total: page.total };
    }
}
