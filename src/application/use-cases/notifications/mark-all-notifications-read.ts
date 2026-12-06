import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class MarkAllNotificationsRead {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly now: () => Date = () => new Date(),
    ) {}

    execute(input: { context: AuthenticatedContext }): Promise<number> {
        return this.notifications.markAllRead(input.context.ownerUserId, this.now());
    }
}
