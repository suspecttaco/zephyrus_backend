import type { Notification } from "../../../domain/entities/notification.js";
import type { NotificationType } from "../../../domain/enums.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { Page, PageQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListNotifications {
    constructor(private readonly notifications: INotificationRepository) {}

    execute(input: {
        context: AuthenticatedContext;
        read?: boolean;
        type?: NotificationType;
        query: PageQuery;
    }): Promise<Page<Notification>> {
        return this.notifications.search({
            ...input.query,
            userId: input.context.ownerUserId,
            read: input.read,
            type: input.type,
        });
    }
}
