import type { Notification } from "../../../domain/entities/notification.js";
import type { NotificationType } from "../../../domain/enums.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { Page, PageQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { MaterializeReleaseNotifications } from "../release-notes/materialize-release-notifications.js";

export class ListNotifications {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly releaseNotifications: Pick<MaterializeReleaseNotifications, "execute">,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        read?: boolean;
        type?: NotificationType;
        query: PageQuery;
    }): Promise<Page<Notification>> {
        await this.releaseNotifications.execute(input.context.ownerUserId);
        return this.notifications.search({
            ...input.query,
            userId: input.context.ownerUserId,
            read: input.read,
            type: input.type,
        });
    }
}
