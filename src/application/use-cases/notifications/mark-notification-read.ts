import type { Notification } from "../../../domain/entities/notification.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class MarkNotificationRead {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(input: { context: AuthenticatedContext; notificationId: string }): Promise<Notification> {
        const notification = await this.notifications.markRead(
            input.notificationId,
            input.context.ownerUserId,
            this.now(),
        );
        if (!notification) throw new NotFoundError("resource not found");
        return notification;
    }
}
