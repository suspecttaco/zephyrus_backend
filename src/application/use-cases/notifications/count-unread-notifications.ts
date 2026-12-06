import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class CountUnreadNotifications {
    constructor(private readonly notifications: INotificationRepository) {}

    execute(input: { context: AuthenticatedContext }): Promise<number> {
        return this.notifications.countUnread(input.context.ownerUserId);
    }
}
