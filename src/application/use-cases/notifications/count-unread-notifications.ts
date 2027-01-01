import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { MaterializeReleaseNotifications } from "../release-notes/materialize-release-notifications.js";

export class CountUnreadNotifications {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly releaseNotifications: Pick<MaterializeReleaseNotifications, "execute">,
    ) {}

    async execute(input: { context: AuthenticatedContext }): Promise<number> {
        await this.releaseNotifications.execute(input.context.ownerUserId);
        return this.notifications.countUnread(input.context.ownerUserId);
    }
}
