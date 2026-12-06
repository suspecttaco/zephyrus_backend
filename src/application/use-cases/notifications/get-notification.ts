import type { Notification } from "../../../domain/entities/notification.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class GetNotification {
    constructor(private readonly notifications: INotificationRepository) {}

    // Ajena, inexistente o mal formada dan el mismo error: la bandeja no revela qué ids existen.
    async execute(input: { context: AuthenticatedContext; notificationId: string }): Promise<Notification> {
        const notification = await this.notifications.findOwned(input.notificationId, input.context.ownerUserId);
        if (!notification) throw new NotFoundError("resource not found");
        return notification;
    }
}
